package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/mikilimj/Quoll/server/internal/server"
)

func adminReset(args []string) error {
	flags := flag.NewFlagSet("quoll admin-reset", flag.ContinueOnError)
	username := flags.String("user", "", "Account username (defaults to ADMIN_USER)")
	quick := flags.Bool("quick", false, "Expire after 5 minutes")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("usage: quoll admin-reset [--user Admin] [--quick]")
	}
	cfg, err := server.EnvConfig(os.Getenv, version)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	password, expires, err := server.ResetUserPassword(ctx, cfg, *username, *quick)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(os.Stdout, "Pending password: %s\nExpires: %s\n", password, expires.Format(time.RFC3339))
	return err
}
