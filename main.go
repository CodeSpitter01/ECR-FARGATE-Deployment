package main

import (
	"context"
	"embed"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

//go:embed static/*
var staticEmbedFS embed.FS

type App struct {
	store *Store
	feed  *FeedEngine
	crash *CrashEngine
}

func main() {
	dataPath := "data/store.json"
	if v := os.Getenv("DATA_PATH"); v != "" {
		dataPath = v
	}
	port := "8080"
	if v := os.Getenv("PORT"); v != "" {
		port = v
	}

	store, err := newStore(dataPath)
	if err != nil {
		log.Fatalf("store init failed: %v", err)
	}

	feed := newFeedEngine()
	crash := newCrashEngine(store, feed)
	app := &App{store: store, feed: feed, crash: crash}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	go feed.Start(ctx)
	go crash.Start(ctx)

	mux := http.NewServeMux()

	// Auth & Account
	mux.HandleFunc("/api/auth/register", app.handleRegister)
	mux.HandleFunc("/api/auth/login", app.handleLogin)
	mux.HandleFunc("/api/auth/logout", app.handleLogout)
	mux.HandleFunc("/api/auth/me", app.handleMe)
	mux.HandleFunc("/api/fairness/rotate", app.handleRotateSeeds)

	// Wallet & History
	mux.HandleFunc("/api/wallet/recharge", app.handleRecharge)
	mux.HandleFunc("/api/history", app.handleHistory)

	// Games
	mux.HandleFunc("/api/mines/state", app.handleMinesState)
	mux.HandleFunc("/api/mines/start", app.handleMinesStart)
	mux.HandleFunc("/api/mines/reveal", app.handleMinesReveal)
	mux.HandleFunc("/api/mines/cashout", app.handleMinesCashout)
	mux.HandleFunc("/api/dice/play", app.handleDicePlay)
	mux.HandleFunc("/api/limbo/play", app.handleLimboPlay)
	mux.HandleFunc("/api/plinko/tables", app.handlePlinkoTables)
	mux.HandleFunc("/api/plinko/drop", app.handlePlinkoDrop)
	mux.HandleFunc("/api/crash/state", app.handleCrashState)
	mux.HandleFunc("/api/crash/bet", app.handleCrashBet)
	mux.HandleFunc("/api/crash/cashout", app.handleCrashCashout)

	// Live SSE Streams & Snapshots
	mux.HandleFunc("/api/stream/bets", app.handleFeedStream)
	mux.HandleFunc("/api/feed", app.handleFeedSnapshot)
	mux.HandleFunc("/api/stream/crash", app.handleCrashStream)

	// Static Frontend
	subFS, err := fs.Sub(staticEmbedFS, "static")
	if err != nil {
		log.Fatalf("embed static failed: %v", err)
	}
	mux.Handle("/", http.FileServer(http.FS(subFS)))

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("Wager (Stake Clone) running at http://localhost:%s", port)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server error: %v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	<-sigCh
	cancel()

	shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutCancel()
	_ = srv.Shutdown(shutCtx)
	log.Println("Server stopped cleanly.")
}
