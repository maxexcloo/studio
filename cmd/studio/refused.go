package main

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"path/filepath"

	"github.com/maxexcloo/studio/internal/store"
)

// findRefused lists, without changing anything, the media whose prompt, caption or tags Studio refuses for
// sexualising anyone not clearly an adult, by account and media ID, and counts the jobs and Recent
// prompts like them, for the owner to delete. It never prints a prompt.
func findRefused(ctx context.Context, dataDir string, out io.Writer) error {
	db, err := store.Open(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	return db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT account_id,id FROM media WHERE deleted_at IS NULL AND refused(prompt||char(10)||caption||char(10)||tags) ORDER BY account_id,id`)
		if err != nil {
			return err
		}
		type match struct{ account, id int64 }
		media, err := store.Collect(rows, func(rows *sql.Rows) (m match, err error) { return m, rows.Scan(&m.account, &m.id) })
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "Media: %d\n", len(media))
		for i, m := range media {
			if i == 0 || media[i-1].account != m.account {
				if i > 0 {
					fmt.Fprintln(out)
				}
				fmt.Fprintf(out, "Account %d:", m.account)
			}
			fmt.Fprintf(out, " %d", m.id)
		}
		if len(media) > 0 {
			fmt.Fprintln(out)
		}
		for _, count := range []struct{ label, query string }{
			{"Jobs", `SELECT count(*) FROM jobs WHERE refused(prompt)`},
			{"Recent prompts", `SELECT count(*) FROM prompt_history WHERE refused(prompt)`},
		} {
			var n int
			if err := tx.QueryRowContext(ctx, count.query).Scan(&n); err != nil {
				return err
			}
			fmt.Fprintf(out, "%s: %d\n", count.label, n)
		}
		return nil
	})
}
