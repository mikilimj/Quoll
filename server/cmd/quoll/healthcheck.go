package main

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/mikilimj/Quoll/server/internal/server"
)

func healthcheck() error {
	cfg, err := server.EnvConfig(os.Getenv, version)
	if err != nil {
		return err
	}
	if ip := net.ParseIP(cfg.Host); ip.IsUnspecified() {
		if ip.To4() != nil {
			cfg.Host = "127.0.0.1"
		} else {
			cfg.Host = "::1"
		}
	}
	endpoint := url.URL{Scheme: "http", Host: cfg.Addr(), Path: "/api/health"}
	client := &http.Client{
		Transport: &http.Transport{},
		Timeout:   3 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	response, err := client.Get(endpoint.String())
	if err != nil {
		return fmt.Errorf("healthcheck: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck: %s", response.Status)
	}
	return nil
}
