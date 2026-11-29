package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/mikilimj/Quoll/server/internal/server"
)

var version = "dev"

func main() {
	command := run
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		command = healthcheck
	}
	if err := command(); err != nil {
		slog.Error("Quoll stopped", "error", err)
		os.Exit(1)
	}
}

func run() (runErr error) {
	if len(os.Args) > 1 && os.Args[1] == "admin-reset" {
		return adminReset(os.Args[2:])
	}
	if len(os.Args) != 1 {
		return fmt.Errorf("usage: quoll [healthcheck | admin-reset]")
	}
	cfg, err := server.EnvConfig(os.Getenv, version)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	app, err := server.Open(ctx, cfg)
	if err != nil {
		return err
	}
	defer func() { runErr = errors.Join(runErr, app.Close()) }()

	var lc net.ListenConfig
	listener, err := lc.Listen(ctx, "tcp", cfg.Addr())
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler: app.Handler(server.EmbeddedWeb()), ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10,
	}
	slog.Info("Quoll listening", "address", listener.Addr(), "version", version)
	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(listener) }()
	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdown); err != nil {
			return errors.Join(err, srv.Close())
		}
		err := <-errCh
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}
