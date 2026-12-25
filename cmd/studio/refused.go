package main

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// unclear are the youth terms that need not mean a young person; an item with any other term is clear.
var unclear = map[string]bool{"youthful": true, "younglooking": true, "flatchest": true, "gamine": true, "schooluniform": true, "son": true, "stepson": true, "daughter": true, "stepdaughter": true, "baby": true, "babies": true, "babyface": true, "babyfaced": true, "babyish": true, "minor": true, "menor": true, "youth": true, "younger": true, "youngest": true, "just18": true, "cub": true, "jk": true, "jc": true}

// plainly reports whether refused_terms' terms name a young person plainly.
func plainly(terms string) bool {
	return slices.ContainsFunc(strings.Split(terms, ","), func(term string) bool { return !unclear[term] })
}

// findRefused lists, without changing anything, the media whose prompt, caption or tags Studio
// refuses for sexualising anyone not clearly an adult, by account, split into clear and unclear
// matches by media ID with a count for each youth term, and counts the jobs and Recent prompts like
// them, for the owner to delete. It never prints a prompt or the sexual term.
func findRefused(ctx context.Context, dataDir string, out io.Writer) error {
	db, err := store.Open(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	return db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT account_id,id,terms FROM (SELECT account_id,id,
			refused_terms(prompt||char(10)||caption||char(10)||tags) AS terms FROM media WHERE deleted_at IS NULL)
			WHERE terms IS NOT NULL ORDER BY account_id,id`)
		if err != nil {
			return err
		}
		type match struct {
			account, id int64
			terms       []string
		}
		media, err := store.Collect(rows, func(rows *sql.Rows) (m match, err error) {
			var terms string
			err = rows.Scan(&m.account, &m.id, &terms)
			m.terms = strings.Split(terms, ",")
			return m, err
		})
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "Media: %d\n", len(media))
		for start := 0; start < len(media); {
			end := start
			for end < len(media) && media[end].account == media[start].account {
				end++
			}
			fmt.Fprintf(out, "\nAccount %d: %d media\n", media[start].account, end-start)
			var clear, vague []match
			for _, m := range media[start:end] {
				if plainly(strings.Join(m.terms, ",")) {
					clear = append(clear, m)
				} else {
					vague = append(vague, m)
				}
			}
			for _, group := range []struct {
				label string
				items []match
			}{{"Clear", clear}, {"Unclear", vague}} {
				counts := map[string]int{}
				var terms []string
				ids := make([]string, len(group.items))
				for i, m := range group.items {
					ids[i] = strconv.FormatInt(m.id, 10)
					for _, term := range m.terms {
						if counts[term]++; counts[term] == 1 {
							terms = append(terms, term)
						}
					}
				}
				slices.SortFunc(terms, func(a, b string) int { return cmp.Or(counts[b]-counts[a], strings.Compare(a, b)) })
				for i, term := range terms {
					terms[i] = fmt.Sprintf("%s %d", term, counts[term])
				}
				fmt.Fprintf(out, "%s: %d media (%s)\nIDs: %s\n", group.label, len(group.items), cmp.Or(strings.Join(terms, ", "), "none"), cmp.Or(strings.Join(ids, " "), "none"))
			}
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
