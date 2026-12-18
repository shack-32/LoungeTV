package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"loungetv/internal/server"
	"loungetv/internal/store"
)

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	addr := flag.String("addr", env("LOUNGE_ADDR", ":8080"), "HTTP listen address")
	dbPath := flag.String("db", env("LOUNGE_DB", "lounge.db"), "SQLite database path")
	flag.Parse()

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	st, err := store.Open(*dbPath)
	if err != nil {
		logger.Error("could not open database", "error", err)
		os.Exit(1)
	}
	defer st.Close()

	srv := server.New(st, logger)

	if pw := os.Getenv("LOUNGE_ADMIN_PASSWORD"); pw != "" {
		if err := srv.SeedAdmin(pw); err != nil {
			logger.Error("could not seed admin password", "error", err)
			os.Exit(1)
		}
	}
	exists, _ := adminExists(st)
	if !exists {
		logger.Warn("no admin account yet: open /admin to create the admin password, or set LOUNGE_ADMIN_PASSWORD")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	srv.StartScheduler(ctx)
	srv.StartArtworkBackfill()

	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutdownCtx)
	}()

	logger.Info("Lounge TV backend listening", "addr", *addr, "db", *dbPath)
	if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

func adminExists(st *store.Store) (bool, error) {
	var n int
	err := st.DB.QueryRow(`SELECT COUNT(*) FROM admins`).Scan(&n)
	return n > 0, err
}
