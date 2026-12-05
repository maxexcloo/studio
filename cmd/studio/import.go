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

func importLegacy(ctx context.Context, args []string, out, progress io.Writer) error {
	flags := flag.NewFlagSet("import-legacy", flag.ContinueOnError)
	flags.SetOutput(progress)
	from := flags.String("from", "", "legacy data directory")
	dry := flags.Bool("dry-run", false, "count records without writing")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if *from == "" || flags.NArg() != 0 {
		return fmt.Errorf("usage: studio import-legacy --from <legacy data dir> [--dry-run]")
	}
	var target string
	if !*dry {
		var err error
		target, err = config.DataDirectory()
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
	return nil
}
