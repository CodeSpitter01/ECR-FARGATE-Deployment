package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"
)

const (
	minBetCents int64 = 10        // $0.10
	maxBetCents int64 = 100000000 // $1,000,000.00 safety cap
)

// provablyFairFloat produces a uniform float64 in [0, 1) using HMAC-SHA256(serverSeed, clientSeed:nonce:cursor).
func provablyFairFloat(serverSeed, clientSeed string, nonce int64, cursor int) float64 {
	mac := hmac.New(sha256.New, []byte(serverSeed))
	msg := fmt.Sprintf("%s:%d:%d", clientSeed, nonce, cursor)
	mac.Write([]byte(msg))
	sum := mac.Sum(nil)
	// Use top 53 bits for full IEEE 754 float64 precision in [0, 1)
	raw := binary.BigEndian.Uint64(sum[:8]) >> 11
	return float64(raw) / float64(uint64(1)<<53)
}

func parseBetCents(betFloat float64) (int64, error) {
	if math.IsNaN(betFloat) || math.IsInf(betFloat, 0) {
		return 0, fmt.Errorf("invalid bet amount")
	}
	cents := int64(math.Round(betFloat * 100.0))
	if cents < minBetCents {
		return 0, fmt.Errorf("minimum bet is $0.10")
	}
	if cents > maxBetCents {
		return 0, fmt.Errorf("maximum bet exceeded")
	}
	return cents, nil
}

func payoutFromMult(betCents int64, mult float64) int64 {
	return int64(math.Floor(float64(betCents)*mult + 1e-9))
}

func round2(v float64) float64 {
	return math.Floor(v*100.0+1e-9) / 100.0
}

// ---------- MINES ----------

// minesMultiplier matches Stake Originals published Mines formula: 0.99 / (C(25-m, k) / C(25, k)).
func minesMultiplier(mines, revealed int) float64 {
	if revealed <= 0 {
		return 1.0
	}
	prob := 1.0
	for i := 0; i < revealed; i++ {
		prob *= float64(25-mines-i) / float64(25-i)
	}
	if prob <= 0 {
		return 1.0
	}
	return round2(0.99 / prob)
}

func containsInt(slice []int, v int) bool {
	for _, x := range slice {
		if x == v {
			return true
		}
	}
	return false
}

func (a *App) handleMinesState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	a.store.mu.RLock()
	u := a.store.users[uid]
	if u == nil || u.ActiveMines == nil {
		a.store.mu.RUnlock()
		writeJSON(w, http.StatusOK, map[string]any{"active": false})
		return
	}
	g := u.ActiveMines
	rev := make([]int, len(g.Revealed))
	copy(rev, g.Revealed)
	betCents := g.BetCents
	mc := g.MineCount
	curMult := minesMultiplier(mc, len(rev))
	nextMult := minesMultiplier(mc, len(rev)+1)
	if len(rev) >= 25-mc {
		nextMult = curMult
	}
	a.store.mu.RUnlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"active":          true,
		"bet_cents":       betCents,
		"bet":             float64(betCents) / 100.0,
		"mine_count":      mc,
		"revealed":        rev,
		"multiplier":      curMult,
		"next_multiplier": nextMult,
		"payout_cents":    payoutFromMult(betCents, curMult),
	})
}

func (a *App) handleMinesStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	var req struct {
		Bet       float64 `json:"bet"`
		MineCount int     `json:"mine_count"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	betCents, err := parseBetCents(req.Bet)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.MineCount < 1 || req.MineCount > 24 {
		writeError(w, http.StatusBadRequest, "mine count must be between 1 and 24")
		return
	}

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.ActiveMines != nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusConflict, "finish or cash out your current mines game first")
		return
	}
	if u.BalanceCents < betCents {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient balance — recharge in your Wallet")
		return
	}
	u.BalanceCents -= betCents
	u.Nonce++
	nonce := u.Nonce

	// Provably fair Fisher-Yates shuffle on 25 tiles
	tiles := make([]int, 25)
	for i := 0; i < 25; i++ {
		tiles[i] = i
	}
	for i := 24; i > 0; i-- {
		j := int(math.Floor(provablyFairFloat(u.ServerSeed, u.ClientSeed, nonce, 24-i) * float64(i+1)))
		tiles[i], tiles[j] = tiles[j], tiles[i]
	}
	mines := make([]int, req.MineCount)
	copy(mines, tiles[:req.MineCount])

	u.ActiveMines = &ActiveMinesGame{
		ID:            randomHex(6),
		BetCents:      betCents,
		MineCount:     req.MineCount,
		MinePositions: mines,
		Revealed:      []int{},
		Nonce:         nonce,
		StartedAtMs:   time.Now().UnixMilli(),
	}
	nextMult := minesMultiplier(req.MineCount, 1)
	dto := u.toPublicDTO()
	saveErr := a.store.saveLocked()
	a.store.mu.Unlock()
	if saveErr != nil {
		writeError(w, http.StatusInternalServerError, "failed to save game")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"active":          true,
		"bet_cents":       betCents,
		"mine_count":      req.MineCount,
		"revealed":        []int{},
		"multiplier":      1.0,
		"next_multiplier": nextMult,
		"user":            dto,
	})
}

func (a *App) handleMinesReveal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	var req struct {
		Tile int `json:"tile"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Tile < 0 || req.Tile > 24 {
		writeError(w, http.StatusBadRequest, "invalid tile index")
		return
	}

	var publishRec *BetRecord

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil || u.ActiveMines == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "no active mines game")
		return
	}
	g := u.ActiveMines
	if containsInt(g.Revealed, req.Tile) {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "tile already revealed")
		return
	}

	hitMine := containsInt(g.MinePositions, req.Tile)
	if hitMine {
		minePositions := append([]int(nil), g.MinePositions...)
		revealed := append([]int(nil), g.Revealed...)
		detail := fmt.Sprintf("%d mines • %d gems found", g.MineCount, len(revealed))
		rec := a.store.recordBetLocked(u, "mines", g.BetCents, 0, 0.0, detail, g.Nonce)
		publishRec = &rec
		u.ActiveMines = nil
		dto := u.toPublicDTO()
		_ = a.store.saveLocked()
		a.store.mu.Unlock()

		a.feed.Publish(*publishRec)
		writeJSON(w, http.StatusOK, map[string]any{
			"status":         "boom",
			"tile":           req.Tile,
			"revealed":       revealed,
			"mine_positions": minePositions,
			"multiplier":     0.0,
			"payout_cents":   0,
			"bet_record":     rec,
			"user":           dto,
		})
		return
	}

	// Safe gem!
	g.Revealed = append(g.Revealed, req.Tile)
	safeCount := len(g.Revealed)
	maxSafe := 25 - g.MineCount
	curMult := minesMultiplier(g.MineCount, safeCount)
	payout := payoutFromMult(g.BetCents, curMult)

	// Auto-cashout if all safe gems uncovered!
	if safeCount >= maxSafe {
		minePositions := append([]int(nil), g.MinePositions...)
		revealed := append([]int(nil), g.Revealed...)
		u.BalanceCents += payout
		detail := fmt.Sprintf("MAX CLEAR • %d mines • %d gems", g.MineCount, safeCount)
		rec := a.store.recordBetLocked(u, "mines", g.BetCents, payout, curMult, detail, g.Nonce)
		publishRec = &rec
		u.ActiveMines = nil
		dto := u.toPublicDTO()
		_ = a.store.saveLocked()
		a.store.mu.Unlock()

		a.feed.Publish(*publishRec)
		writeJSON(w, http.StatusOK, map[string]any{
			"status":         "cashed_out",
			"tile":           req.Tile,
			"revealed":       revealed,
			"mine_positions": minePositions,
			"multiplier":     curMult,
			"payout_cents":   payout,
			"bet_record":     rec,
			"user":           dto,
		})
		return
	}

	revealed := append([]int(nil), g.Revealed...)
	nextMult := minesMultiplier(g.MineCount, safeCount+1)
	dto := u.toPublicDTO()
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"status":          "gem",
		"tile":            req.Tile,
		"revealed":        revealed,
		"multiplier":      curMult,
		"next_multiplier": nextMult,
		"payout_cents":    payout,
		"user":            dto,
	})
}

func (a *App) handleMinesCashout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil || u.ActiveMines == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "no active mines game")
		return
	}
	g := u.ActiveMines
	if len(g.Revealed) == 0 {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "reveal at least 1 tile before cashing out")
		return
	}
	curMult := minesMultiplier(g.MineCount, len(g.Revealed))
	payout := payoutFromMult(g.BetCents, curMult)
	minePositions := append([]int(nil), g.MinePositions...)
	revealed := append([]int(nil), g.Revealed...)
	u.BalanceCents += payout
	detail := fmt.Sprintf("%d mines • %d gems", g.MineCount, len(revealed))
	rec := a.store.recordBetLocked(u, "mines", g.BetCents, payout, curMult, detail, g.Nonce)
	u.ActiveMines = nil
	dto := u.toPublicDTO()
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	a.feed.Publish(rec)
	writeJSON(w, http.StatusOK, map[string]any{
		"status":         "cashed_out",
		"revealed":       revealed,
		"mine_positions": minePositions,
		"multiplier":     curMult,
		"payout_cents":   payout,
		"bet_record":     rec,
		"user":           dto,
	})
}

// ---------- DICE ----------

func (a *App) handleDicePlay(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	var req struct {
		Bet       float64 `json:"bet"`
		Target    float64 `json:"target"`
		Condition string  `json:"condition"` // "under" or "over"
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	betCents, err := parseBetCents(req.Bet)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	cond := strings.ToLower(req.Condition)
	if cond != "under" && cond != "over" {
		writeError(w, http.StatusBadRequest, "condition must be 'under' or 'over'")
		return
	}
	target := math.Round(req.Target*100) / 100
	if target < 2.0 || target > 98.0 {
		writeError(w, http.StatusBadRequest, "target must be between 2.00 and 98.00")
		return
	}

	var winChance float64
	if cond == "under" {
		winChance = target
	} else {
		winChance = 100.0 - target
	}
	mult := math.Round((99.0/winChance)*10000) / 10000

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.BalanceCents < betCents {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient balance — recharge in your Wallet")
		return
	}
	u.BalanceCents -= betCents
	u.Nonce++
	nonce := u.Nonce

	roll := math.Floor(provablyFairFloat(u.ServerSeed, u.ClientSeed, nonce, 0)*10000) / 100.0
	won := (cond == "under" && roll < target) || (cond == "over" && roll > target)

	var payout int64
	recordMult := 0.0
	if won {
		payout = payoutFromMult(betCents, mult)
		u.BalanceCents += payout
		recordMult = round2(mult)
	}
	detail := fmt.Sprintf("Roll %s %.2f • Got %.2f", cond, target, roll)
	rec := a.store.recordBetLocked(u, "dice", betCents, payout, recordMult, detail, nonce)
	dto := u.toPublicDTO()
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	a.feed.Publish(rec)
	writeJSON(w, http.StatusOK, map[string]any{
		"roll":         roll,
		"target":       target,
		"condition":    cond,
		"win_chance":   round2(winChance),
		"won":          won,
		"multiplier":   round2(mult),
		"payout_cents": payout,
		"bet_record":   rec,
		"user":         dto,
	})
}

// ---------- LIMBO ----------

func (a *App) handleLimboPlay(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	var req struct {
		Bet              float64 `json:"bet"`
		TargetMultiplier float64 `json:"target_multiplier"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	betCents, err := parseBetCents(req.Bet)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	target := math.Floor(req.TargetMultiplier*100+1e-9) / 100.0
	if math.IsNaN(target) || target < 1.01 || target > 1000000.0 {
		writeError(w, http.StatusBadRequest, "target multiplier must be between 1.01x and 1,000,000x")
		return
	}

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.BalanceCents < betCents {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient balance — recharge in your Wallet")
		return
	}
	u.BalanceCents -= betCents
	u.Nonce++
	nonce := u.Nonce

	// 99% RTP inverse distribution: u in (0, 1], result = floor(0.99 / u * 100) / 100
	f := provablyFairFloat(u.ServerSeed, u.ClientSeed, nonce, 0)
	if f < 1e-9 {
		f = 1e-9
	}
	resultMult := math.Floor((0.99/f)*100.0) / 100.0
	if resultMult < 1.0 {
		resultMult = 1.0
	}
	if resultMult > 1000000.0 {
		resultMult = 1000000.0
	}

	won := resultMult >= target
	var payout int64
	recordMult := 0.0
	if won {
		payout = payoutFromMult(betCents, target)
		u.BalanceCents += payout
		recordMult = target
	}
	detail := fmt.Sprintf("Target %.2fx • Result %.2fx", target, resultMult)
	rec := a.store.recordBetLocked(u, "limbo", betCents, payout, recordMult, detail, nonce)
	dto := u.toPublicDTO()
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	a.feed.Publish(rec)
	writeJSON(w, http.StatusOK, map[string]any{
		"result":       resultMult,
		"target":       target,
		"won":          won,
		"multiplier":   recordMult,
		"payout_cents": payout,
		"bet_record":   rec,
		"user":         dto,
	})
}

// ---------- PLINKO (Verified Stake 99% RTP Tables, 8-16 rows, Low/Medium/High) ----------

var plinkoMultipliers = map[int]map[string][]float64{
	8: {
		"low":    {5.6, 2.1, 1.1, 1, 0.5, 1, 1.1, 2.1, 5.6},
		"medium": {13, 3, 1.3, 0.7, 0.4, 0.7, 1.3, 3, 13},
		"high":   {29, 4, 1.5, 0.3, 0.2, 0.3, 1.5, 4, 29},
	},
	9: {
		"low":    {5.6, 2, 1.6, 1, 0.7, 0.7, 1, 1.6, 2, 5.6},
		"medium": {18, 4, 1.7, 0.9, 0.5, 0.5, 0.9, 1.7, 4, 18},
		"high":   {43, 7, 2, 0.6, 0.2, 0.2, 0.6, 2, 7, 43},
	},
	10: {
		"low":    {8.9, 3, 1.4, 1.1, 1, 0.5, 1, 1.1, 1.4, 3, 8.9},
		"medium": {22, 5, 2, 1.4, 0.6, 0.4, 0.6, 1.4, 2, 5, 22},
		"high":   {76, 10, 3, 0.9, 0.3, 0.2, 0.3, 0.9, 3, 10, 76},
	},
	11: {
		"low":    {8.4, 3, 1.9, 1.3, 1, 0.7, 0.7, 1, 1.3, 1.9, 3, 8.4},
		"medium": {24, 6, 3, 1.8, 0.7, 0.5, 0.5, 0.7, 1.8, 3, 6, 24},
		"high":   {120, 14, 5.2, 1.4, 0.4, 0.2, 0.2, 0.4, 1.4, 5.2, 14, 120},
	},
	12: {
		"low":    {10, 3, 1.6, 1.4, 1.1, 1, 0.5, 1, 1.1, 1.4, 1.6, 3, 10},
		"medium": {33, 11, 4, 2, 1.1, 0.6, 0.3, 0.6, 1.1, 2, 4, 11, 33},
		"high":   {170, 24, 8.1, 2, 0.7, 0.2, 0.2, 0.2, 0.7, 2, 8.1, 24, 170},
	},
	13: {
		"low":    {8.1, 4, 3, 1.9, 1.2, 0.9, 0.7, 0.7, 0.9, 1.2, 1.9, 3, 4, 8.1},
		"medium": {43, 13, 6, 3, 1.3, 0.7, 0.4, 0.4, 0.7, 1.3, 3, 6, 13, 43},
		"high":   {260, 37, 11, 4, 1, 0.2, 0.2, 0.2, 0.2, 1, 4, 11, 37, 260},
	},
	14: {
		"low":    {7.1, 4, 1.9, 1.4, 1.3, 1.1, 1, 0.5, 1, 1.1, 1.3, 1.4, 1.9, 4, 7.1},
		"medium": {58, 15, 7, 4, 1.9, 1, 0.5, 0.2, 0.5, 1, 1.9, 4, 7, 15, 58},
		"high":   {420, 56, 18, 5, 1.9, 0.3, 0.2, 0.2, 0.2, 0.3, 1.9, 5, 18, 56, 420},
	},
	15: {
		"low":    {15, 8, 3, 2, 1.5, 1.1, 1, 0.7, 0.7, 1, 1.1, 1.5, 2, 3, 8, 15},
		"medium": {88, 18, 11, 5, 3, 1.3, 0.5, 0.3, 0.3, 0.5, 1.3, 3, 5, 11, 18, 88},
		"high":   {620, 83, 27, 8, 3, 0.5, 0.2, 0.2, 0.2, 0.2, 0.5, 3, 8, 27, 83, 620},
	},
	16: {
		"low":    {16, 9, 2, 1.4, 1.4, 1.2, 1.1, 1, 0.5, 1, 1.1, 1.2, 1.4, 1.4, 2, 9, 16},
		"medium": {110, 41, 10, 5, 3, 1.5, 1, 0.5, 0.3, 0.5, 1, 1.5, 3, 5, 10, 41, 110},
		"high":   {1000, 130, 26, 9, 4, 2, 0.2, 0.2, 0.2, 0.2, 0.2, 2, 4, 9, 26, 130, 1000},
	},
}

func (a *App) handlePlinkoTables(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, plinkoMultipliers)
}

func (a *App) handlePlinkoDrop(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	var req struct {
		Bet  float64 `json:"bet"`
		Rows int     `json:"rows"`
		Risk string  `json:"risk"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	betCents, err := parseBetCents(req.Bet)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	risk := strings.ToLower(req.Risk)
	rowMap, ok := plinkoMultipliers[req.Rows]
	if !ok {
		writeError(w, http.StatusBadRequest, "rows must be between 8 and 16")
		return
	}
	table, ok := rowMap[risk]
	if !ok {
		writeError(w, http.StatusBadRequest, "risk must be low, medium, or high")
		return
	}

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.BalanceCents < betCents {
		a.store.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient balance — recharge in your Wallet")
		return
	}
	u.BalanceCents -= betCents
	u.Nonce++
	nonce := u.Nonce

	path := make([]int, req.Rows)
	bucket := 0
	for i := 0; i < req.Rows; i++ {
		if provablyFairFloat(u.ServerSeed, u.ClientSeed, nonce, i) >= 0.5 {
			path[i] = 1
			bucket++
		} else {
			path[i] = 0
		}
	}
	mult := table[bucket]
	payout := payoutFromMult(betCents, mult)
	u.BalanceCents += payout
	detail := fmt.Sprintf("%d rows • %s risk • slot %d", req.Rows, risk, bucket+1)
	rec := a.store.recordBetLocked(u, "plinko", betCents, payout, mult, detail, nonce)
	dto := u.toPublicDTO()
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	a.feed.Publish(rec)
	writeJSON(w, http.StatusOK, map[string]any{
		"path":         path,
		"bucket":       bucket,
		"multiplier":   mult,
		"payout_cents": payout,
		"bet_record":   rec,
		"user":         dto,
	})
}
