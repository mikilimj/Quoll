package server

import (
	"fmt"
	"net"
	"strconv"
	"strings"
	"unicode/utf8"
)

type Config struct {
	Host, Port          string
	DataDir, AdminUser  string
	Version             string
	AuthEnabled         bool
	AllowInsecurePublic bool
}

func EnvConfig(getenv func(string) string, version string) (Config, error) {
	cfg := Config{
		Host: getenv("HOST"), Port: getenv("PORT"), DataDir: getenv("DATA_DIR"),
		AdminUser: getenv("ADMIN_USER"), Version: version,
		AllowInsecurePublic: getenv("ALLOW_INSECURE_PUBLIC") == "1",
	}
	switch getenv("AUTH") {
	case "", "off":
	case "on":
		cfg.AuthEnabled = true
	default:
		return Config{}, fmt.Errorf("AUTH must be off or on")
	}
	cfg.defaults()
	return cfg, cfg.validate()
}

func (c *Config) defaults() {
	if c.Host == "" {
		c.Host = "127.0.0.1"
	}
	if c.Port == "" {
		c.Port = "8080"
	}
	if c.DataDir == "" {
		c.DataDir = "data"
	}
	if c.AdminUser == "" {
		c.AdminUser = "Admin"
	}
	if c.Version == "" {
		c.Version = "dev"
	}
}

func (c Config) Addr() string {
	host := c.Host
	if strings.EqualFold(host, "localhost") {
		host = "127.0.0.1"
	}
	return net.JoinHostPort(host, c.Port)
}

func (c Config) validate() error {
	port, err := strconv.ParseUint(c.Port, 10, 16)
	if err != nil || port == 0 {
		return fmt.Errorf("PORT must be an integer from 1 to 65535")
	}
	if !utf8.ValidString(c.AdminUser) || strings.TrimSpace(c.AdminUser) == "" {
		return fmt.Errorf("ADMIN_USER must be a nonblank username")
	}
	if !c.AuthEnabled && !c.AllowInsecurePublic && !strings.EqualFold(c.Host, "localhost") && !net.ParseIP(c.Host).IsLoopback() {
		return fmt.Errorf("AUTH=off requires a loopback HOST or ALLOW_INSECURE_PUBLIC=1")
	}
	return nil
}
