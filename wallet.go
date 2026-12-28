package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

var allowedRechargeTiers = map[int]int64{
	10:  1000,
	50:  5000,
	100: 10000,
}

func (a *App) handleRecharge(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	_, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please create an ID or log in first")
		return
	}
	var req struct {
		Amount int `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	addCents, valid := allowedRechargeTiers[req.Amount]
	if !valid {
		writeError(w, http.StatusBadRequest, "allowed recharge amounts are $10, $50, or $100")
		return
	}
	tierKey := strconv.Itoa(req.Amount)

	a.store.mu.Lock()
	u := a.store.users[uid]
	if u == nil {
		a.store.mu.Unlock()
		writeError(w, http.StatusUnauthorized, "user not found")
		return
	}
	now := time.Now().UnixMilli()
	nextAvail := u.RechargeCooldowns[tierKey]
	if nextAvail > now {
		remMs := nextAvail - now
		remSec := (remMs + 999) / 1000
		a.store.mu.Unlock()
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":             fmt.Sprintf("$%d recharge is cooling down (%02d:%02d left)", req.Amount, remSec/60, remSec%60),
			"tier":              tierKey,
			"next_available_ms": nextAvail,
			"remaining_ms":      remMs,
			"server_time_ms":    now,
		})
		return
	}
	u.BalanceCents += addCents
	nextMs := now + rechargeCooldownMs
	u.RechargeCooldowns[tierKey] = nextMs
	dto := u.toPublicDTO()
	err := a.store.saveLocked()
	a.store.mu.Unlock()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save wallet update")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"added":             req.Amount,
		"tier":              tierKey,
		"next_available_ms": nextMs,
		"server_time_ms":    now,
		"user":              dto,
	})
}

func (a *App) handleHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	dto, uid, ok := a.getAuthUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "please log in first")
		return
	}
	limit := 50
	if lStr := r.URL.Query().Get("limit"); lStr != "" {
		if n, err := strconv.Atoi(lStr); err == nil && n > 0 {
			limit = n
		}
	}
	gameFilter := r.URL.Query().Get("game")
	recs, err := a.store.GetHistory(uid, limit, gameFilter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load history")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":    dto,
		"history": recs,
	})
}
