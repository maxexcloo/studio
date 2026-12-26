package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"path/filepath"
	"runtime"

	"github.com/maxexcloo/studio/internal/updater"
)

func runUpdate(ctx context.Context, exePath string, args []string) error {
	flags := flag.NewFlagSet("studio-agent update", flag.ContinueOnError)
	checkOnly := flags.Bool("check", false, "check for a newer release without installing")
	force := flags.Bool("force", false, "install the latest release even on dev or matching builds")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("usage: studio-agent update [--check] [--force]")
	}
	if updater.InContainer() {
		return errors.New("update: studio-agent is running in a container; update its image instead")
	}
	if _, ok := updater.AssetNameFor("studio-agent", runtime.GOOS, runtime.GOARCH); !ok {
		return fmt.Errorf("update: no prebuilt release binary for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	if exePath == "" {
		var err error
		exePath, err = updater.ExecutablePath()
		if err != nil {
			return fmt.Errorf("update: %w", err)
		}
	}
	if !*checkOnly && !updater.DirWritable(filepath.Dir(exePath)) {
		return fmt.Errorf("update: %s is not writable", filepath.Dir(exePath))
	}
	u := updater.New(updater.Options{
		Binary:         "studio-agent",
		ExecutablePath: exePath,
		Version:        version,
		Mode:           updater.ModeCheck,
	})
	if *checkOnly {
		status, err := u.Check(ctx)
		if err != nil {
			return err
		}
		if status.Available {
			fmt.Printf("studio-agent %s is available (running %s)\n%s\n", status.Latest, status.Current, status.ReleaseURL)
			return nil
		}
		if status.Dev {
			fmt.Printf("Running development build (%s); latest release is %s\n", status.Current, status.Latest)
			return nil
		}
		fmt.Printf("studio-agent %s is up to date\n", status.Current)
		return nil
	}
	status, err := u.Apply(ctx, *force)
	if errors.Is(err, updater.ErrUpToDate) {
		fmt.Printf("studio-agent %s is already up to date\n", status.Current)
		return nil
	}
	if errors.Is(err, updater.ErrDevBuild) {
		return errors.New("update: running a development build; pass --force to replace it with the latest release")
	}
	if err != nil {
		return err
	}
	fmt.Printf("Updated studio-agent from %s to %s\n", status.Current, status.Latest)
	return nil
}
