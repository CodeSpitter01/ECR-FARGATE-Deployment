package main

import (
	"context"
	"encoding/json"
	"fmt"
	mrand "math/rand"
	"net/http"
	"sync"
	"time"
)

var simUsernames = []string{
	"Kairo99", "Hidden", "NovaBet", "Riya_X", "Vortex77", "PixelAce",
	"ApexFlip", "Zenith24", "Maverick", "LunaSpin", "ShadowBet", "DriftKing",
	"OnyxPlay", "CyberWolf", "EchoVibe", "KryptoFox", "SolRunner", "MintyChip",
	"TurboDice", "NeonPulse", "Aarav_S", "MaxRoll", "Hidden", "BlazeMode",
	"GhostSpin", "OrionStake", "Koda21", "FrostByte", "VelvetAce", "SkyHigh88",
	"RohanG", "ZedX", "HyperDrop", "LuckyK", "SoraWin", "Vexed",
	"TitanRoll", "DriftX", "Hidden", "Crimson7", "AeroPlay", "PulseBet",
	"Ananya_M", "BoltCash", "NyxPlayer", "Phantom_9", "QuantumBet", "KiteRun",
}

func randomSimUsername() string {
	return simUsernames[mrand.Intn(len(simUsernames))]
}

type FeedSnapshot struct {
	AllBets     []BetRecord    `json:"all_bets"`
	HighRollers []BetRecord    `json:"high_rollers"`
	PlayingNow  map[string]int `json:"playing_now"`
}

type FeedEngine struct {
	mu          sync.Mutex
	allBets     []BetRecord
	highRollers []BetRecord
	subs        map[chan []byte]struct{}
	playingNow  map[string]int
}

func newFeedEngine() *FeedEngine {
	f := &FeedEngine{
		allBets:     make([]BetRecord, 0, 40),
		highRollers: make([]BetRecord, 0, 30),
		subs:        make(map[chan []byte]struct{}),
		playingNow: map[string]int{
			"mines":  1842,
			"dice":   1419,
			"limbo":  963,
			"plinko": 2274,
			"crash":  3105,
		},
	}
	now := time.Now().UnixMilli()
	// Pre-populate realistic live feed immediately on load
	for i := 0; i < 20; i++ {
		rec := generateSimulatedBet()
		rec.TimestampMs = now - int64((20-i)*1100)
		f.pushLocked(rec)
	}
	return f
}

func generateSimulatedBet() BetRecord {
	games := []string{"mines", "dice", "limbo", "plinko", "crash"}
	game := games[mrand.Intn(len(games))]
	betAmounts := []int64{50, 100, 200, 500, 1000, 1500, 2500, 5000, 10000, 25000, 50000, 120000}
	// Weight toward smaller/realistic bets with occasional high rollers
	idx := mrand.Intn(len(betAmounts))
	if mrand.Float64() < 0.65 && idx > 6 {
		idx = mrand.Intn(7)
	}
	bet := betAmounts[idx]

	var mult float64
	var won bool
	u := mrand.Float64()
	switch game {
	case "mines":
		if u < 0.48 {
			won = true
			mult = round2(1.18 + mathExpSample(0.65, 18.0))
		}
	case "dice":
		if u < 0.50 {
			won = true
			mult = round2(1.30 + mathExpSample(0.95, 14.0))
		}
	case "limbo":
		if u < 0.40 {
			won = true
			mult = round2(1.50 + mathExpSample(1.8, 85.0))
		}
	case "plinko":
		roll := mrand.Float64()
		switch {
		case roll < 0.46:
			mult = []float64{0.2, 0.3, 0.5, 0.7}[mrand.Intn(4)]
		case roll < 0.62:
			mult = 1.0
		case roll < 0.90:
			mult = []float64{1.3, 1.5, 2.0, 3.0, 4.0}[mrand.Intn(5)]
		case roll < 0.985:
			mult = []float64{5.6, 9.0, 10.0, 16.0, 26.0}[mrand.Intn(5)]
		default:
			mult = []float64{41.0, 110.0, 130.0}[mrand.Intn(3)]
		}
		won = mult >= 1.0
	case "crash":
		if u < 0.46 {
			won = true
			mult = round2(1.15 + mathExpSample(1.2, 24.0))
		}
	}

	var payout int64
	outcome := "loss"
	if game == "plinko" {
		payout = payoutFromMult(bet, mult)
		if payout > bet {
			outcome = "win"
		} else if payout == bet {
			outcome = "push"
		}
	} else if won {
		payout = payoutFromMult(bet, mult)
		outcome = "win"
	} else {
		mult = 0.0
	}

	return BetRecord{
		ID:          randomHex(6),
		Game:        game,
		Username:    randomSimUsername(),
		BetCents:    bet,
		Multiplier:  mult,
		PayoutCents: payout,
		ProfitCents: payout - bet,
		Outcome:     outcome,
		TimestampMs: time.Now().UnixMilli(),
		IsSimulated: true,
	}
}

func mathExpSample(scale, capVal float64) float64 {
	u := mrand.Float64()
	if u < 0.001 {
		u = 0.001
	}
	v := -scale * (1.0 / (u + 0.08))
	if v < 0 {
		v = -v
	}
	if v > capVal {
		v = capVal
	}
	return v
}

func (f *FeedEngine) pushLocked(rec BetRecord) {
	f.allBets = append([]BetRecord{rec}, f.allBets...)
	if len(f.allBets) > 30 {
		f.allBets = f.allBets[:30]
	}
	if rec.BetCents >= 5000 || rec.PayoutCents >= 15000 {
		f.highRollers = append([]BetRecord{rec}, f.highRollers...)
		if len(f.highRollers) > 20 {
			f.highRollers = f.highRollers[:20]
		}
	}
}

func (f *FeedEngine) Publish(rec BetRecord) {
	f.mu.Lock()
	f.pushLocked(rec)
	// Slightly drift playing counts to feel alive
	for k, v := range f.playingNow {
		delta := mrand.Intn(7) - 3
		v += delta
		if v < 400 {
			v = 400
		}
		f.playingNow[k] = v
	}
	payload := map[string]any{
		"bet":         rec,
		"playing_now": copyMap(f.playingNow),
	}
	raw, _ := json.Marshal(payload)
	subs := make([]chan []byte, 0, len(f.subs))
	for ch := range f.subs {
		subs = append(subs, ch)
	}
	f.mu.Unlock()

	for _, ch := range subs {
		select {
		case ch <- raw:
		default:
		}
	}
}

func copyMap(in map[string]int) map[string]int {
	out := make(map[string]int, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func (f *FeedEngine) Snapshot() FeedSnapshot {
	f.mu.Lock()
	defer f.mu.Unlock()
	all := make([]BetRecord, len(f.allBets))
	copy(all, f.allBets)
	high := make([]BetRecord, len(f.highRollers))
	copy(high, f.highRollers)
	return FeedSnapshot{
		AllBets:     all,
		HighRollers: high,
		PlayingNow:  copyMap(f.playingNow),
	}
}

func (f *FeedEngine) Subscribe() chan []byte {
	ch := make(chan []byte, 16)
	f.mu.Lock()
	f.subs[ch] = struct{}{}
	f.mu.Unlock()
	return ch
}

func (f *FeedEngine) Unsubscribe(ch chan []byte) {
	f.mu.Lock()
	delete(f.subs, ch)
	close(ch)
	f.mu.Unlock()
}

func (f *FeedEngine) Start(ctx context.Context) {
	for {
		delay := time.Duration(650+mrand.Intn(1100)) * time.Millisecond
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
			f.Publish(generateSimulatedBet())
		}
	}
}

func (a *App) handleFeedSnapshot(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, a.feed.Snapshot())
}

func (a *App) handleFeedStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	snapBytes, err := json.Marshal(map[string]any{"snapshot": a.feed.Snapshot()})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not encode feed snapshot")
		return
	}
	if _, err := fmt.Fprintf(w, "data: %s\n\n", snapBytes); err != nil {
		return
	}
	flusher.Flush()

	ch := a.feed.Subscribe()
	defer a.feed.Unsubscribe(ch)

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
