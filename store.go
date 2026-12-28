package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	initialBalanceCents int64 = 10000 // $100.00 starter balance for new IDs
	maxHistoryPerUser         = 500
	rechargeCooldownMs  int64 = 10 * 60 * 1000 // 10 minutes per individual tier
)

var (
	ErrUserExists   = errors.New("username already taken")
	ErrInvalidCreds = errors.New("invalid username or password")
	ErrNotFound     = errors.New("not found")
	ErrInsufficient = errors.New("insufficient balance")
)

type BetRecord struct {
	ID          string  `json:"id"`
	Game        string  `json:"game"`
	Username    string  `json:"username"`
	BetCents    int64   `json:"bet_cents"`
	Multiplier  float64 `json:"multiplier"`
	PayoutCents int64   `json:"payout_cents"`
	ProfitCents int64   `json:"profit_cents"`
	Outcome     string  `json:"outcome"` // "win", "loss", "push"
	Detail      string  `json:"detail"`
	TimestampMs int64   `json:"timestamp_ms"`
	Nonce       int64   `json:"nonce"`
	IsSimulated bool    `json:"is_simulated,omitempty"`
}

type PerGameStat struct {
	Played       int64 `json:"played"`
	Wins         int64 `json:"wins"`
	Losses       int64 `json:"losses"`
	Pushes       int64 `json:"pushes"`
	WageredCents int64 `json:"wagered_cents"`
	WonCents     int64 `json:"won_cents"`
}

type ActiveMinesGame struct {
	ID            string `json:"id"`
	BetCents      int64  `json:"bet_cents"`
	MineCount     int    `json:"mine_count"`
	MinePositions []int  `json:"mine_positions"` // never serialized in API responses
	Revealed      []int  `json:"revealed"`
	Nonce         int64  `json:"nonce"`
	StartedAtMs   int64  `json:"started_at_ms"`
}

type User struct {
	ID                string                  `json:"id"`
	Username          string                  `json:"username"`
	UsernameLower     string                  `json:"username_lower"`
	SaltHex           string                  `json:"salt_hex"`
	PasswordHashHex   string                  `json:"password_hash_hex"`
	BalanceCents      int64                   `json:"balance_cents"`
	TotalGames        int64                   `json:"total_games"`
	Wins              int64                   `json:"wins"`
	Losses            int64                   `json:"losses"`
	Pushes            int64                   `json:"pushes"`
	TotalWageredCents int64                   `json:"total_wagered_cents"`
	TotalWonCents     int64                   `json:"total_won_cents"`
	GameStats         map[string]*PerGameStat `json:"game_stats"`
	History           []BetRecord             `json:"history"`
	RechargeCooldowns map[string]int64        `json:"recharge_cooldowns"` // "10","50","100" -> next available unix ms
	ClientSeed        string                  `json:"client_seed"`
	ServerSeed        string                  `json:"server_seed"`
	PrevServerSeed    string                  `json:"prev_server_seed"`
	Nonce             int64                   `json:"nonce"`
	ActiveMines       *ActiveMinesGame        `json:"active_mines,omitempty"`
	CreatedAtMs       int64                   `json:"created_at_ms"`
}

type Session struct {
	Token     string `json:"token"`
	UserID    string `json:"user_id"`
	ExpiresMs int64  `json:"expires_ms"`
}

type persistedData struct {
	Users    map[string]*User    `json:"users"`    // userID -> User
	Sessions map[string]*Session `json:"sessions"` // token -> Session
}

// PublicUserDTO is safe to send to browsers (omits password hash, salt, raw server seed, mine locations).
type PublicUserDTO struct {
	ID                string                  `json:"id"`
	Username          string                  `json:"username"`
	BalanceCents      int64                   `json:"balance_cents"`
	Balance           float64                 `json:"balance"`
	TotalGames        int64                   `json:"total_games"`
	Wins              int64                   `json:"wins"`
	Losses            int64                   `json:"losses"`
	Pushes            int64                   `json:"pushes"`
	TotalWageredCents int64                   `json:"total_wagered_cents"`
	TotalWonCents     int64                   `json:"total_won_cents"`
	NetProfitCents    int64                   `json:"net_profit_cents"`
	GameStats         map[string]*PerGameStat `json:"game_stats"`
	RechargeCooldowns map[string]int64        `json:"recharge_cooldowns"`
	ServerTimeMs      int64                   `json:"server_time_ms"`
	ClientSeed        string                  `json:"client_seed"`
	ServerSeedHash    string                  `json:"server_seed_hash"`
	PrevServerSeed    string                  `json:"prev_server_seed"`
	Nonce             int64                   `json:"nonce"`
	HasActiveMines    bool                    `json:"has_active_mines"`
	CreatedAtMs       int64                   `json:"created_at_ms"`
}

type Store struct {
	mu       sync.RWMutex
	path     string
	users    map[string]*User
	byName   map[string]string // username_lower -> userID
	sessions map[string]*Session
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return hex.EncodeToString(b)
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func newStore(path string) (*Store, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	// #nosec G703 -- path comes from DATA_PATH at process startup, not request input.
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	s := &Store{
		path:     path,
		users:    make(map[string]*User),
		byName:   make(map[string]string),
		sessions: make(map[string]*Session),
	}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) load() error {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	var pd persistedData
	if err := json.Unmarshal(raw, &pd); err != nil {
		return fmt.Errorf("failed to parse store %s: %w", s.path, err)
	}
	if pd.Users != nil {
		s.users = pd.Users
	}
	if pd.Sessions != nil {
		s.sessions = pd.Sessions
	}
	now := time.Now().UnixMilli()
	for id, u := range s.users {
		if u.GameStats == nil {
			u.GameStats = make(map[string]*PerGameStat)
		}
		if u.RechargeCooldowns == nil {
			u.RechargeCooldowns = make(map[string]int64)
		}
		if u.History == nil {
			u.History = []BetRecord{}
		}
		if u.ClientSeed == "" {
			u.ClientSeed = "wager-" + randomHex(6)
		}
		if u.ServerSeed == "" {
			u.ServerSeed = randomHex(32)
		}
		s.byName[strings.ToLower(u.Username)] = id
	}
	// Prune expired sessions
	for tok, sess := range s.sessions {
		if sess.ExpiresMs <= now || s.users[sess.UserID] == nil {
			delete(s.sessions, tok)
		}
	}
	return nil
}

// saveLocked writes atomically via temp file + rename. Caller must hold s.mu.Lock().
func (s *Store) saveLocked() error {
	pd := persistedData{
		Users:    s.users,
		Sessions: s.sessions,
	}
	data, err := json.MarshalIndent(pd, "", "  ")
	if err != nil {
		return err
	}
	// #nosec G703 -- the directory and name come from DATA_PATH at process startup, not request input.
	tmpFile, err := os.CreateTemp(filepath.Dir(s.path), "."+filepath.Base(s.path)+"-*.tmp")
	if err != nil {
		return err
	}
	tmp := tmpFile.Name()
	// #nosec G703 -- tmp is the generated same-directory temporary file.
	defer func() { _ = os.Remove(tmp) }()
	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	// #nosec G703 -- s.path is an absolute startup configuration path, not request input.
	return os.Rename(tmp, s.path)
}

func (u *User) toPublicDTO() PublicUserDTO {
	statsCopy := make(map[string]*PerGameStat, len(u.GameStats))
	for k, v := range u.GameStats {
		c := *v
		statsCopy[k] = &c
	}
	cdCopy := make(map[string]int64, len(u.RechargeCooldowns))
	for _, tier := range []string{"10", "50", "100"} {
		cdCopy[tier] = u.RechargeCooldowns[tier]
	}
	return PublicUserDTO{
		ID:                u.ID,
		Username:          u.Username,
		BalanceCents:      u.BalanceCents,
		Balance:           float64(u.BalanceCents) / 100.0,
		TotalGames:        u.TotalGames,
		Wins:              u.Wins,
		Losses:            u.Losses,
		Pushes:            u.Pushes,
		TotalWageredCents: u.TotalWageredCents,
		TotalWonCents:     u.TotalWonCents,
		NetProfitCents:    u.TotalWonCents - u.TotalWageredCents,
		GameStats:         statsCopy,
		RechargeCooldowns: cdCopy,
		ServerTimeMs:      time.Now().UnixMilli(),
		ClientSeed:        u.ClientSeed,
		ServerSeedHash:    sha256Hex(u.ServerSeed),
		PrevServerSeed:    u.PrevServerSeed,
		Nonce:             u.Nonce,
		HasActiveMines:    u.ActiveMines != nil,
		CreatedAtMs:       u.CreatedAtMs,
	}
}

func (s *Store) recordBetLocked(u *User, game string, betCents, payoutCents int64, mult float64, detail string, nonce int64) BetRecord {
	profit := payoutCents - betCents
	outcome := "loss"
	if payoutCents > betCents {
		outcome = "win"
	} else if payoutCents == betCents {
		outcome = "push"
	}

	u.TotalGames++
	u.TotalWageredCents += betCents
	u.TotalWonCents += payoutCents
	switch outcome {
	case "win":
		u.Wins++
	case "loss":
		u.Losses++
	case "push":
		u.Pushes++
	}

	gs, ok := u.GameStats[game]
	if !ok {
		gs = &PerGameStat{}
		u.GameStats[game] = gs
	}
	gs.Played++
	gs.WageredCents += betCents
	gs.WonCents += payoutCents
	switch outcome {
	case "win":
		gs.Wins++
	case "loss":
		gs.Losses++
	case "push":
		gs.Pushes++
	}

	rec := BetRecord{
		ID:          randomHex(6),
		Game:        game,
		Username:    u.Username,
		BetCents:    betCents,
		Multiplier:  mult,
		PayoutCents: payoutCents,
		ProfitCents: profit,
		Outcome:     outcome,
		Detail:      detail,
		TimestampMs: time.Now().UnixMilli(),
		Nonce:       nonce,
	}
	u.History = append([]BetRecord{rec}, u.History...)
	if len(u.History) > maxHistoryPerUser {
		u.History = u.History[:maxHistoryPerUser]
	}
	return rec
}

func (s *Store) CreateUser(username, saltHex, passHashHex string) (*User, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	lower := strings.ToLower(username)
	if _, exists := s.byName[lower]; exists {
		return nil, "", ErrUserExists
	}
	now := time.Now().UnixMilli()
	u := &User{
		ID:                "u_" + randomHex(8),
		Username:          username,
		UsernameLower:     lower,
		SaltHex:           saltHex,
		PasswordHashHex:   passHashHex,
		BalanceCents:      initialBalanceCents,
		GameStats:         make(map[string]*PerGameStat),
		History:           []BetRecord{},
		RechargeCooldowns: map[string]int64{"10": 0, "50": 0, "100": 0},
		ClientSeed:        "wager-" + randomHex(6),
		ServerSeed:        randomHex(32),
		Nonce:             0,
		CreatedAtMs:       now,
	}
	tok := randomHex(32)
	s.users[u.ID] = u
	s.byName[lower] = u.ID
	s.sessions[tok] = &Session{
		Token:     tok,
		UserID:    u.ID,
		ExpiresMs: now + 30*24*3600*1000,
	}
	if err := s.saveLocked(); err != nil {
		return nil, "", err
	}
	return u, tok, nil
}

func (s *Store) GetUserByUsername(username string) *User {
	s.mu.RLock()
	defer s.mu.RUnlock()
	id, ok := s.byName[strings.ToLower(username)]
	if !ok {
		return nil
	}
	return s.users[id]
}

func (s *Store) CreateSession(userID string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.users[userID] == nil {
		return "", ErrNotFound
	}
	tok := randomHex(32)
	s.sessions[tok] = &Session{
		Token:     tok,
		UserID:    userID,
		ExpiresMs: time.Now().UnixMilli() + 30*24*3600*1000,
	}
	if err := s.saveLocked(); err != nil {
		return "", err
	}
	return tok, nil
}

func (s *Store) DeleteSession(token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.sessions[token]; ok {
		delete(s.sessions, token)
		_ = s.saveLocked()
	}
}

func (s *Store) GetUserBySession(token string) (PublicUserDTO, string, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	sess, ok := s.sessions[token]
	if !ok || sess.ExpiresMs <= time.Now().UnixMilli() {
		return PublicUserDTO{}, "", false
	}
	u, ok := s.users[sess.UserID]
	if !ok {
		return PublicUserDTO{}, "", false
	}
	return u.toPublicDTO(), u.ID, true
}

func (s *Store) GetHistory(userID string, limit int, gameFilter string) ([]BetRecord, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	u := s.users[userID]
	if u == nil {
		return nil, ErrNotFound
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	out := make([]BetRecord, 0, limit)
	for _, r := range u.History {
		if gameFilter != "" && gameFilter != "all" && r.Game != gameFilter {
			continue
		}
		out = append(out, r)
		if len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (s *Store) RotateSeeds(userID, newClientSeed string) (PublicUserDTO, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	u := s.users[userID]
	if u == nil {
		return PublicUserDTO{}, ErrNotFound
	}
	newClientSeed = strings.TrimSpace(newClientSeed)
	if len(newClientSeed) > 64 {
		newClientSeed = newClientSeed[:64]
	}
	if newClientSeed != "" {
		u.ClientSeed = newClientSeed
	}
	u.PrevServerSeed = u.ServerSeed
	u.ServerSeed = randomHex(32)
	u.Nonce = 0
	if err := s.saveLocked(); err != nil {
		return PublicUserDTO{}, err
	}
	return u.toPublicDTO(), nil
}
