package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"net/http"
	"sync"
	"time"
)

const (
	crashGrowthRate    = 0.085 // M(t) = exp(0.085 * t); hits 2x in ~8.15s, 5x in ~18.9s
	crashBettingWindow = 6 * time.Second
	crashCooldown      = 3500 * time.Millisecond
)

type CrashPlayerBet struct {
	UserID       string  `json:"user_id"`
	Username     string  `json:"username"`
	BetCents     int64   `json:"bet_cents"`
	AutoCashout  float64 `json:"auto_cashout"`
	CashedOut    bool    `json:"cashed_out"`
	CashoutMult  float64 `json:"cashout_mult"`
	PayoutCents  int64   `json:"payout_cents"`
	Nonce        int64   `json:"nonce"`
	IsBot        bool    `json:"is_bot"`
	BotJoinAtMs  int64   `json:"-"`
	BotTarget    float64 `json:"-"`
	BotAnnounced bool    `json:"-"`
}

type CrashPublicBet struct {
	Username    string  `json:"username"`
	BetCents    int64   `json:"bet_cents"`
	CashedOut   bool    `json:"cashed_out"`
	CashoutMult float64 `json:"cashout_mult"`
	PayoutCents int64   `json:"payout_cents"`
	IsBot       bool    `json:"is_bot"`
}

type CrashSnapshot struct {
	RoundID      int64            `json:"round_id"`
	Phase        string           `json:"phase"` // "betting", "running", "crashed"
	Multiplier   float64          `json:"multiplier"`
	ElapsedMs    int64            `json:"elapsed_ms"`
	CountdownMs  int64            `json:"countdown_ms"`
	CrashPoint   float64          `json:"crash_point,omitempty"` // ONLY populated in "crashed" phase
	History      []float64        `json:"history"`
	Bets         []CrashPublicBet `json:"bets"`
	ServerTimeMs int64            `json:"server_time_ms"`
}

type CrashEngine struct {
	mu          sync.Mutex
	store       *Store
	feed        *FeedEngine
	roundID     int64
	phase       string
	startedAt   time.Time
	betEndsAt   time.Time
	crashEndsAt time.Time
	crashPoint  float64
	curMult     float64
	history     []float64
	bets        map[string]*CrashPlayerBet // userID or botKey -> bet
	pendingBots []*CrashPlayerBet
	subs        map[chan []byte]struct{}
}

func cryptoFloat01() float64 {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	v := binary.BigEndian.Uint64(b[:]) >> 11
	return float64(v) / float64(uint64(1)<<53)
}

func cryptoIntn(n int) int {
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return int(v.Int64())
}

func generateCrashPoint() float64 {
	u := cryptoFloat01()
	if u < 1e-6 {
		u = 1e-6
	}
	cp := math.Floor((0.99/u)*100.0) / 100.0
	if cp < 1.00 {
		cp = 1.00
	}
	if cp > 10000.00 {
		cp = 10000.00
	}
	return cp
}

func newCrashEngine(store *Store, feed *FeedEngine) *CrashEngine {
	return &CrashEngine{
		store:   store,
		feed:    feed,
		roundID: 1000,
		phase:   "betting",
		history: []float64{2.41, 1.38, 11.74, 1.05, 3.12, 1.84, 5.66, 2.09, 1.22, 7.83},
		bets:    make(map[string]*CrashPlayerBet),
		subs:    make(map[chan []byte]struct{}),
	}
}

func (c *CrashEngine) Start(ctx context.Context) {
	c.mu.Lock()
	c.startBettingLocked()
	c.mu.Unlock()

	ticker := time.NewTicker(80 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.tick()
		}
	}
}

func (c *CrashEngine) startBettingLocked() {
	c.roundID++
	c.phase = "betting"
	c.curMult = 1.00
	c.crashPoint = 0
	c.betEndsAt = time.Now().Add(crashBettingWindow)
	c.bets = make(map[string]*CrashPlayerBet)
	c.pendingBots = c.spawnBotSchedule()
}

func (c *CrashEngine) spawnBotSchedule() []*CrashPlayerBet {
	count := 5 + cryptoIntn(7) // 5–11 simulated players per round
	nowMs := time.Now().UnixMilli()
	out := make([]*CrashPlayerBet, 0, count)
	used := make(map[string]bool)
	for i := 0; i < count; i++ {
		name := randomSimUsername()
		for used[name] {
			name = randomSimUsername()
		}
		used[name] = true
		betChoices := []int64{100, 200, 500, 1000, 1500, 2500, 5000, 10000, 25000, 50000}
		bet := betChoices[cryptoIntn(len(betChoices))]
		// Realistic target distribution
		u := cryptoFloat01()
		var target float64
		switch {
		case u < 0.45:
			target = round2(1.15 + cryptoFloat01()*1.15)
		case u < 0.80:
			target = round2(2.30 + cryptoFloat01()*3.0)
		default:
			target = round2(5.50 + cryptoFloat01()*18.0)
		}
		joinDelay := int64(200 + cryptoIntn(int(crashBettingWindow.Milliseconds())-600))
		out = append(out, &CrashPlayerBet{
			UserID:      fmt.Sprintf("bot_%d_%d", c.roundID, i),
			Username:    name,
			BetCents:    bet,
			IsBot:       true,
			BotJoinAtMs: nowMs + joinDelay,
			BotTarget:   target,
		})
	}
	return out
}

func (c *CrashEngine) tick() {
	var toBroadcast []byte
	var publishFeed []BetRecord

	c.mu.Lock()
	now := time.Now()
	nowMs := now.UnixMilli()

	switch c.phase {
	case "betting":
		// Release scheduled bots smoothly during betting countdown
		for _, bot := range c.pendingBots {
			if !bot.BotAnnounced && nowMs >= bot.BotJoinAtMs {
				bot.BotAnnounced = true
				c.bets[bot.UserID] = bot
			}
		}
		if now.After(c.betEndsAt) {
			c.phase = "running"
			c.startedAt = now
			c.crashPoint = generateCrashPoint()
			c.curMult = 1.00
		}

	case "running":
		elapsed := now.Sub(c.startedAt).Seconds()
		mult := math.Floor(math.Exp(crashGrowthRate*elapsed)*100.0) / 100.0
		if mult < 1.00 {
			mult = 1.00
		}

		// Handle instant 1.00x crash or threshold hit
		if c.crashPoint <= 1.00 || mult >= c.crashPoint {
			// First honor any auto-cashouts at or below crashPoint (protects against tick overshoot)
			if c.crashPoint >= 1.01 {
				for _, b := range c.bets {
					if b.CashedOut {
						continue
					}
					if b.IsBot && c.crashPoint >= b.BotTarget {
						b.CashedOut = true
						b.CashoutMult = b.BotTarget
						b.PayoutCents = payoutFromMult(b.BetCents, b.BotTarget)
					} else if !b.IsBot && b.AutoCashout >= 1.01 && c.crashPoint >= b.AutoCashout {
						b.CashedOut = true
						b.CashoutMult = b.AutoCashout
						b.PayoutCents = payoutFromMult(b.BetCents, b.AutoCashout)
						rec := c.settleUserCrashWin(b)
						if rec != nil {
							publishFeed = append(publishFeed, *rec)
						}
					}
				}
			}
			c.curMult = c.crashPoint
			c.phase = "crashed"
			c.crashEndsAt = now.Add(crashCooldown)
			c.history = append([]float64{c.crashPoint}, c.history...)
			if len(c.history) > 16 {
				c.history = c.history[:16]
			}
			// Settle all remaining un-cashed human bets as losses
			for _, b := range c.bets {
				if b.IsBot || b.CashedOut {
					continue
				}
				rec := c.settleUserCrashLoss(b)
				if rec != nil {
					publishFeed = append(publishFeed, *rec)
				}
			}
		} else {
			c.curMult = mult
			// Process bot & human auto-cashouts
			for _, b := range c.bets {
				if b.CashedOut {
					continue
				}
				if b.IsBot {
					if mult >= b.BotTarget {
						b.CashedOut = true
						b.CashoutMult = b.BotTarget
						b.PayoutCents = payoutFromMult(b.BetCents, b.BotTarget)
					}
				} else if b.AutoCashout >= 1.01 && mult >= b.AutoCashout && c.crashPoint >= b.AutoCashout {
					b.CashedOut = true
					b.CashoutMult = b.AutoCashout
					b.PayoutCents = payoutFromMult(b.BetCents, b.AutoCashout)
					rec := c.settleUserCrashWin(b)
					if rec != nil {
						publishFeed = append(publishFeed, *rec)
					}
				}
			}
		}

	case "crashed":
		if now.After(c.crashEndsAt) {
			c.startBettingLocked()
		}
	}

	snap := c.snapshotLocked()
	toBroadcast, _ = json.Marshal(snap)
	subs := make([]chan []byte, 0, len(c.subs))
	for ch := range c.subs {
		subs = append(subs, ch)
	}
	c.mu.Unlock()

	for _, ch := range subs {
		select {
		case ch <- toBroadcast:
		default:
		}
	}
	for _, rec := range publishFeed {
		c.feed.Publish(rec)
	}
}

func (c *CrashEngine) settleUserCrashWin(b *CrashPlayerBet) *BetRecord {
	c.store.mu.Lock()
	defer c.store.mu.Unlock()
	u := c.store.users[b.UserID]
	if u == nil {
		return nil
	}
	u.BalanceCents += b.PayoutCents
	detail := fmt.Sprintf("Round #%d • Cashed @ %.2fx", c.roundID, b.CashoutMult)
	rec := c.store.recordBetLocked(u, "crash", b.BetCents, b.PayoutCents, b.CashoutMult, detail, b.Nonce)
	_ = c.store.saveLocked()
	return &rec
}

func (c *CrashEngine) settleUserCrashLoss(b *CrashPlayerBet) *BetRecord {
	c.store.mu.Lock()
	defer c.store.mu.Unlock()
	u := c.store.users[b.UserID]
	if u == nil {
		return nil
	}
	detail := fmt.Sprintf("Round #%d • Crashed @ %.2fx", c.roundID, c.crashPoint)
	rec := c.store.recordBetLocked(u, "crash", b.BetCents, 0, 0.0, detail, b.Nonce)
	_ = c.store.saveLocked()
	return &rec
}

func (c *CrashEngine) snapshotLocked() CrashSnapshot {
	now := time.Now()
	var elapsedMs, countdownMs int64
	switch c.phase {
	case "running":
		elapsedMs = now.Sub(c.startedAt).Milliseconds()
	case "betting":
		countdownMs = c.betEndsAt.Sub(now).Milliseconds()
		if countdownMs < 0 {
			countdownMs = 0
		}
	case "crashed":
		countdownMs = c.crashEndsAt.Sub(now).Milliseconds()
		if countdownMs < 0 {
			countdownMs = 0
		}
	}

	bets := make([]CrashPublicBet, 0, len(c.bets))
	for _, b := range c.bets {
		bets = append(bets, CrashPublicBet{
			Username:    b.Username,
			BetCents:    b.BetCents,
			CashedOut:   b.CashedOut,
			CashoutMult: b.CashoutMult,
			PayoutCents: b.PayoutCents,
			IsBot:       b.IsBot,
		})
	}
	histCopy := make([]float64, len(c.history))
	copy(histCopy, c.history)

	snap := CrashSnapshot{
		RoundID:      c.roundID,
		Phase:        c.phase,
		Multiplier:   c.curMult,
		ElapsedMs:    elapsedMs,
		CountdownMs:  countdownMs,
		History:      histCopy,
		Bets:         bets,
		ServerTimeMs: now.UnixMilli(),
	}
	if c.phase == "crashed" {
		snap.CrashPoint = c.crashPoint
	}
	return snap
}

func (c *CrashEngine) Snapshot() CrashSnapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.snapshotLocked()
}

func (c *CrashEngine) Subscribe() chan []byte {
	ch := make(chan []byte, 16)
	c.mu.Lock()
	c.subs[ch] = struct{}{}
	c.mu.Unlock()
	return ch
}

func (c *CrashEngine) Unsubscribe(ch chan []byte) {
	c.mu.Lock()
	delete(c.subs, ch)
	close(ch)
	c.mu.Unlock()
}

func (a *App) handleCrashStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	// Send immediate snapshot
	snapBytes, err := json.Marshal(a.crash.Snapshot())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not encode crash snapshot")
		return
	}
	if _, err := fmt.Fprintf(w, "data: %s\n\n", snapBytes); err != nil {
		return
	}
	flusher.Flush()

	ch := a.crash.Subscribe()
	defer a.crash.Unsubscribe(ch)

	for {
		select {
		case <-r.Context().Done():
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			if _, err := fmt.Fprintf(w, "data: %s\n\n", msg); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (a *App) handleCrashState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.crash.Snapshot())
}

func (a *App) handleCrashBet(w http.ResponseWriter, r *http.Request) {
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
		Bet         float64 `json:"bet"`
		AutoCashout float64 `json:"auto_cashout"`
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
	auto := 0.0
	if req.AutoCashout > 0 {
		auto = round2(req.AutoCashout)
		if auto < 1.01 || auto > 10000.0 {
			writeError(w, http.StatusBadRequest, "auto cashout must be between 1.01x and 10,000x")
			return
		}
	}

	a.crash.mu.Lock()
	if a.crash.phase != "betting" {
		a.crash.mu.Unlock()
		writeError(w, http.StatusConflict, "betting window closed — wait for next round")
		return
	}
	if _, already := a.crash.bets[uid]; already {
		a.crash.mu.Unlock()
		writeError(w, http.StatusConflict, "you already placed a bet on this round")
		return
	}

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil {
		a.store.mu.Unlock()
		a.crash.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	if u.BalanceCents < betCents {
		a.store.mu.Unlock()
		a.crash.mu.Unlock()
		writeError(w, http.StatusBadRequest, "insufficient balance — recharge in your Wallet")
		return
	}
	u.BalanceCents -= betCents
	u.Nonce++
	nonce := u.Nonce
	username := u.Username
	dto := u.toPublicDTO()
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	a.crash.bets[uid] = &CrashPlayerBet{
		UserID:      uid,
		Username:    username,
		BetCents:    betCents,
		AutoCashout: auto,
		Nonce:       nonce,
	}
	roundID := a.crash.roundID
	a.crash.mu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"round_id":     roundID,
		"bet_cents":    betCents,
		"auto_cashout": auto,
		"user":         dto,
	})
}

func (a *App) handleCrashCashout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}

	a.crash.mu.Lock()
	if a.crash.phase != "running" {
		a.crash.mu.Unlock()
		writeError(w, http.StatusConflict, "round is not currently running")
		return
	}
	bet, exists := a.crash.bets[uid]
	if !exists || bet.CashedOut {
		a.crash.mu.Unlock()
		writeError(w, http.StatusBadRequest, "no active bet to cash out")
		return
	}
	elapsed := time.Since(a.crash.startedAt).Seconds()
	mult := math.Floor(math.Exp(crashGrowthRate*elapsed)*100.0) / 100.0
	if mult < 1.00 {
		mult = 1.00
	}
	if mult >= a.crash.crashPoint {
		a.crash.mu.Unlock()
		writeError(w, http.StatusConflict, "too late — round crashed!")
		return
	}
	bet.CashedOut = true
	bet.CashoutMult = mult
	bet.PayoutCents = payoutFromMult(bet.BetCents, mult)

	rec := a.crash.settleUserCrashWin(bet)
	a.store.mu.RLock()
	var dto PublicUserDTO
	if u := a.store.users[uid]; u != nil {
		dto = u.toPublicDTO()
	}
	a.store.mu.RUnlock()
	a.crash.mu.Unlock()

	if rec != nil {
		a.feed.Publish(*rec)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"multiplier":   mult,
		"payout_cents": bet.PayoutCents,
		"bet_record":   rec,
		"user":         dto,
	})
}
