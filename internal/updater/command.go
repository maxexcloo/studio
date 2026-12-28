package updater

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"path/filepath"
	"runtime"
)

// Command runs binary's update command ("studio" or "studio-agent"), calling it name in what it says.
func Command(ctx context.Context, binary, name, version, exePath string, args []string) error {
	flags := flag.NewFlagSet(binary+" update", flag.ContinueOnError)
	checkOnly := flags.Bool("check", false, "check for a newer release without installing")
	force := flags.Bool("force", false, "install the latest release even on dev or matching builds")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("usage: " + binary + " update [--check] [--force]")
	}
	if InContainer() {
		return errors.New("update: " + name + " is running in a container; update its image instead")
	}
	if _, ok := AssetNameFor(binary, runtime.GOOS, runtime.GOARCH); !ok {
		return fmt.Errorf("update: no prebuilt release binary for %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	if exePath == "" {
		var err error
		exePath, err = ExecutablePath()
		if err != nil {
			return fmt.Errorf("update: %w", err)
		}
	}
	if !*checkOnly && !DirWritable(filepath.Dir(exePath)) {
		return fmt.Errorf("update: %s is not writable", filepath.Dir(exePath))
	}
	u := New(Options{
		Binary:         binary,
		ExecutablePath: exePath,
		Version:        version,
		Mode:           ModeCheck,
	})
	if *checkOnly {
		status, err := u.Check(ctx)
		if err != nil {
			return err
		}
		if status.Available {
			fmt.Printf("%s %s is available (running %s)\n%s\n", name, status.Latest, status.Current, status.ReleaseURL)
			return nil
		}
		if status.Dev {
			fmt.Printf("Running development build (%s); latest release is %s\n", status.Current, status.Latest)
			return nil
		}
		fmt.Printf("%s %s is up to date\n", name, status.Current)
		return nil
	}
	status, err := u.Apply(ctx, *force)
	if errors.Is(err, ErrUpToDate) {
		fmt.Printf("%s %s is already up to date\n", name, status.Current)
		return nil
	}
	if errors.Is(err, ErrDevBuild) {
		return errors.New("update: running a development build; pass --force to replace it with the latest release")
	}
	if err != nil {
		return err
	}
	fmt.Printf("Updated %s from %s to %s\n", name, status.Current, status.Latest)
	return nil
}
