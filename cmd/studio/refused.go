package main

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// findRefused lists, without changing anything, the media whose prompt, caption or tags Studio
// refuses for sexualising anyone not clearly an adult, by account and media ID with a count for each
// youth term that matched, and counts the jobs and Recent prompts like them, for the owner to delete.
// It never prints a prompt or the sexual term.
// otherWords are the youth terms that need not describe a young person, listed apart from ages and
// descriptions of one.
var otherWords = map[string]bool{"minor": true, "baby": true, "babies": true, "kid": true, "kiddie": true, "kiddo": true, "kiddy": true, "son": true, "stepson": true, "daughter": true, "stepdaughter": true, "cub": true, "youth": true, "infant": true, "kinder": true, "jk": true, "jc": true, "menor": true, "menores": true}

func findRefused(ctx context.Context, dataDir string, out io.Writer) error {
	db, err := store.Open(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	return db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT account_id,id,term FROM (SELECT account_id,id,
			refused_term(prompt||char(10)||caption||char(10)||tags) AS term FROM media WHERE deleted_at IS NULL)
			WHERE term IS NOT NULL ORDER BY account_id,id`)
		if err != nil {
			return err
		}
		type match struct {
			account, id int64
			term        string
		}
		media, err := store.Collect(rows, func(rows *sql.Rows) (m match, err error) { return m, rows.Scan(&m.account, &m.id, &m.term) })
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "Media: %d\n", len(media))
		for start := 0; start < len(media); {
			end := start
			for end < len(media) && media[end].account == media[start].account {
				end++
			}
			var people, other []string
			counts := map[string]int{}
			fmt.Fprintf(out, "\nAccount %d: %d media\n", media[start].account, end-start)
			for _, m := range media[start:end] {
				if counts[m.term]++; counts[m.term] == 1 {
					if otherWords[m.term] {
						other = append(other, m.term)
					} else {
						people = append(people, m.term)
					}
				}
			}
			for _, group := range []struct {
				label string
				terms []string
			}{{"Ages & people", people}, {"Other words", other}} {
				slices.SortFunc(group.terms, func(a, b string) int { return cmp.Or(counts[b]-counts[a], strings.Compare(a, b)) })
				parts := make([]string, len(group.terms))
				for i, term := range group.terms {
					parts[i] = fmt.Sprintf("%s %d", term, counts[term])
				}
				fmt.Fprintf(out, "%s: %s\n", group.label, cmp.Or(strings.Join(parts, ", "), "none"))
			}
			fmt.Fprint(out, "IDs:")
			for _, m := range media[start:end] {
				fmt.Fprintf(out, " %d", m.id)
			}
			fmt.Fprintln(out)
			start = end
		}
		fmt.Fprintln(out)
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
