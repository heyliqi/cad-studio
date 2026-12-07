package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/heyliqi/cad-studio/apps/api/internal/converter"
	"github.com/heyliqi/cad-studio/apps/api/internal/seed"
	"github.com/heyliqi/cad-studio/apps/api/internal/server"
	"github.com/heyliqi/cad-studio/apps/api/internal/store"
)

func envOrDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	addr := envOrDefault("CAD_STUDIO_ADDR", ":8080")
	dataDir := envOrDefault("CAD_STUDIO_DATA_DIR", "./data")
	webDir := envOrDefault("CAD_STUDIO_WEB_DIR", "")
	fixturesDir := envOrDefault("CAD_STUDIO_FIXTURES_DIR", "../../tests/fixtures")

	dwgBridge := converter.NewDwgBridgeFromEnv()
	st, err := store.NewSQLiteStore(dataDir, dwgBridge)
	if err != nil {
		log.Fatalf("[cad-studio-api] failed to initialize SQLite store at %s: %v", dataDir, err)
	}
	defer st.Close()

	if err := seed.EnsureSeeded(context.Background(), st, fixturesDir); err != nil {
		log.Printf("[cad-studio-api] warning during initial seed: %v", err)
	}

	srv := server.NewServer(st, dwgBridge, webDir)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv,
		ReadHeaderTimeout: 15 * time.Second,
	}

	go func() {
		log.Printf("[cad-studio-api] listening on %s (data=%s, web=%s, dwg_converter=%v)",
			addr, dataDir, webDir, dwgBridge.IsConfigured())
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[cad-studio-api] server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
}
