package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"
)

const (
	sessionCookieName = "wager_session"
	pbkdf2Iterations  = 60000
)

var usernameRegex = regexp.MustCompile(`^[a-zA-Z0-9_]{3,20}$`)

// pbkdf2SHA256 implements RFC 2898 PBKDF2 using Go stdlib HMAC-SHA256 (zero external deps).
func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	hLen := sha256.Size
	numBlocks := (keyLen + hLen - 1) / hLen
	var out []byte
	blockIdx := make([]byte, 4)

	for block := 1; block <= numBlocks; block++ {
		mac := hmac.New(sha256.New, password)
		mac.Write(salt)
		binary.BigEndian.PutUint32(blockIdx, uint32(block))
		mac.Write(blockIdx)
		u := mac.Sum(nil)
		t := make([]byte, len(u))
		copy(t, u)

		for i := 1; i < iter; i++ {
			mac = hmac.New(sha256.New, password)
			mac.Write(u)
			u = mac.Sum(nil)
			for j := range t {
				t[j] ^= u[j]
			}
		}
		out = append(out, t...)
	}
	return out[:keyLen]
}

func hashPassword(password string) (saltHex, hashHex string, err error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", "", err
	}
	derived := pbkdf2SHA256([]byte(password), salt, pbkdf2Iterations, 32)
	return hex.EncodeToString(salt), hex.EncodeToString(derived), nil
}

func verifyPassword(password, saltHex, expectedHashHex string) bool {
	salt, err := hex.DecodeString(saltHex)
	if err != nil {
		return false
	}
	expected, err := hex.DecodeString(expectedHashHex)
	if err != nil {
		return false
	}
	got := pbkdf2SHA256([]byte(password), salt, pbkdf2Iterations, len(expected))
	return subtle.ConstantTimeCompare(got, expected) == 1
}

func sessionCookieSecure(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	forwardedProto := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0])
	return strings.EqualFold(forwardedProto, "https")
}

func setSessionCookie(w http.ResponseWriter, r *http.Request, token string) {
	// #nosec G124 -- Secure follows the request transport so localhost HTTP remains functional.
	// nosemgrep: go.lang.security.audit.net.cookie-missing-secure.cookie-missing-secure -- Secure follows the request transport for localhost compatibility.
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		Secure:   sessionCookieSecure(r),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   30 * 24 * 3600,
	})
}

func clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	// #nosec G124 -- Secure follows the request transport so localhost HTTP remains functional.
	// nosemgrep: go.lang.security.audit.net.cookie-missing-secure.cookie-missing-secure -- Secure follows the request transport for localhost compatibility.
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		Secure:   sessionCookieSecure(r),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func (a *App) getAuthUser(r *http.Request) (PublicUserDTO, string, bool) {
	c, err := r.Cookie(sessionCookieName)
	if err != nil || c.Value == "" {
		return PublicUserDTO{}, "", false
	}
	return a.store.GetUserBySession(c.Value)
}

func (a *App) handleRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	username := strings.TrimSpace(req.Username)
	if !usernameRegex.MatchString(username) {
		writeError(w, http.StatusBadRequest, "username must be 3-20 characters (letters, numbers, underscore)")
		return
	}
	if len(req.Password) < 4 || len(req.Password) > 72 {
		writeError(w, http.StatusBadRequest, "password must be 4-72 characters")
		return
	}
	saltHex, hashHex, err := hashPassword(req.Password)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not secure password")
		return
	}
	u, tok, err := a.store.CreateUser(username, saltHex, hashHex)
	if err != nil {
		if err == ErrUserExists {
			writeError(w, http.StatusConflict, "that ID / username is already taken")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to create account")
		return
	}
	setSessionCookie(w, r, tok)
	writeJSON(w, http.StatusCreated, map[string]any{"user": u.toPublicDTO()})
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	username := strings.TrimSpace(req.Username)
	u := a.store.GetUserByUsername(username)
	if u == nil || !verifyPassword(req.Password, u.SaltHex, u.PasswordHashHex) {
		writeError(w, http.StatusUnauthorized, "invalid username or password")
		return
	}
	tok, err := a.store.CreateSession(u.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}
	setSessionCookie(w, r, tok)
	dto, _, _ := a.store.GetUserBySession(tok)
	writeJSON(w, http.StatusOK, map[string]any{"user": dto})
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		a.store.DeleteSession(c.Value)
	}
	clearSessionCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (a *App) handleMe(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	dto, _, ok := a.getAuthUser(r)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{
			"user":           nil,
			"server_time_ms": time.Now().UnixMilli(),
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"user":           dto,
		"server_time_ms": time.Now().UnixMilli(),
	})
}

func (a *App) handleRotateSeeds(w http.ResponseWriter, r *http.Request) {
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
		ClientSeed string `json:"client_seed"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	dto, err := a.store.RotateSeeds(uid, req.ClientSeed)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to rotate seeds")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": dto})
}
