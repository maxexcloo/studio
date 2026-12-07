package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/legacy"
)

func importLegacy(ctx context.Context, configPath string, args []string, out, progress io.Writer) error {
	flags := flag.NewFlagSet("import-legacy", flag.ContinueOnError)
	flags.SetOutput(progress)
	from := flags.String("from", "", "legacy data directory")
	dry := flags.Bool("dry-run", false, "report planned record counts and mismatches without writing")
	failOnMismatch := flags.Bool("fail-on-mismatch", false, "return an error after reporting dry-run mismatches")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *from == "" || flags.NArg() != 0 {
		return fmt.Errorf("usage: studio --config <studio.yaml> import-legacy --from <legacy data dir> [--dry-run [--fail-on-mismatch]]")
	}
	if *failOnMismatch && !*dry {
		return fmt.Errorf("--fail-on-mismatch requires --dry-run")
	}
	var target string
	if !*dry {
		var err error
		target, err = config.DataDirectory(configPath)
		if err != nil {
			return err
		}
	}
	stats, err := legacy.Run(ctx, *from, target, *dry, progress)
	if err != nil {
		return err
	}
	if !*dry {
		if err := notifyImport(target); err != nil {
			fmt.Fprintln(progress, "Taste will pick up the imported data when Studio next starts:", err)
		}
	}
	stats.Report(out, *dry)
	if *failOnMismatch && stats.MismatchCount() != 0 {
		return fmt.Errorf("legacy import preflight found %d mismatches", stats.MismatchCount())
	}
	return nil
}

func verifyLegacyCopy(ctx context.Context, configPath string, args []string, out, progress io.Writer) error {
	flags := flag.NewFlagSet("verify-legacy-copy", flag.ContinueOnError)
	flags.SetOutput(progress)
	from := flags.String("from", "", "legacy data directory")
	samples := flags.Int("samples", 20, "random copies to compare with their legacy originals")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *from == "" || flags.NArg() != 0 {
		return fmt.Errorf("usage: studio --config <studio.yaml> verify-legacy-copy --from <legacy data dir> [--samples N]")
	}
	target, err := config.DataDirectory(configPath)
	if err != nil {
		return err
	}
	return legacy.Verify(ctx, *from, target, *samples, out)
}
