package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strconv"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

// clearTables are the other records that keep a prompt, by table and the text it is read from.
// A plugin's table is skipped where its plugin never ran.
var clearTables = []struct{ table, text, finished string }{
	{"jobs", "prompt", "status IN ('done','failed','cancelled')"},
	{"prompt_history", "prompt", "1"},
	{"taste_discards", "prompt", "1"},
	{"dream_cards", "prompt", "status NOT IN ('pending','generating')"},
}

// deleteClear removes for good, through the gallery's own delete, every item whose prompt, caption
// or tags name a young person plainly in sexualised work, those Studio hid but kept for Taste and
// Dream too, and the finished jobs, Recent prompts, Taste discards and Dream cards like them. Run by
// hand only: without confirm, the number of items it would remove, it only counts. It prints counts.
func deleteClear(ctx context.Context, dataDir, confirm string, out io.Writer) error {
	db, err := store.Open(ctx, filepath.Join(dataDir, "studio.sqlite"))
	if err != nil {
		return err
	}
	defer db.Close()
	type item struct {
		account, id int64
		kept        bool
	}
	var items []item
	others := map[string][]int64{}
	err = db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT account_id,id,deleted_at IS NOT NULL,
			refused_terms(prompt||char(10)||caption||char(10)||tags) AS terms FROM media WHERE terms IS NOT NULL`)
		if err != nil {
			return err
		}
		all, err := store.Collect(rows, func(rows *sql.Rows) (i item, err error) {
			var terms string
			if err := rows.Scan(&i.account, &i.id, &i.kept, &terms); err != nil || !plainly(terms) {
				i.id = 0
				return i, err
			}
			return i, nil
		})
		if err != nil {
			return err
		}
		for _, i := range all {
			if i.id != 0 {
				items = append(items, i)
			}
		}
		for _, t := range clearTables {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)`, t.table).Scan(&exists); err != nil || !exists {
				if err != nil {
					return err
				}
				continue
			}
			rows, err := tx.QueryContext(ctx, `SELECT id,terms FROM (SELECT id,refused_terms(`+t.text+`) AS terms FROM `+t.table+` WHERE `+t.finished+`) WHERE terms IS NOT NULL`)
			if err != nil {
				return err
			}
			ids, err := store.Collect(rows, func(rows *sql.Rows) (id int64, err error) {
				var terms string
				if err := rows.Scan(&id, &terms); err != nil || !plainly(terms) {
					return 0, err
				}
				return id, nil
			})
			if err != nil {
				return err
			}
			for _, id := range ids {
				if id != 0 {
					others[t.table] = append(others[t.table], id)
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if confirm != strconv.Itoa(len(items)) {
		if confirm != "" {
			return fmt.Errorf("find-refused: %s doesn't match the %d clear items; nothing was deleted", confirm, len(items))
		}
		fmt.Fprintf(out, "Clear: %d media, %d jobs, %d Recent prompts, %d Taste discards, %d Dream cards\n",
			len(items), len(others["jobs"]), len(others["prompt_history"]), len(others["taste_discards"]), len(others["dream_cards"]))
		fmt.Fprintf(out, "To delete them for good, run: studio find-refused --delete-clear %d\n", len(items))
		return nil
	}
	files, err := media.New(filepath.Join(dataDir, "studio"), db, events.New())
	if err != nil {
		return err
	}
	deleted := 0
	for _, i := range items {
		// What Studio hid but kept has no files left, only its row.
		if i.kept {
			_, err = db.DeleteMedia(ctx, i.account, i.id)
		} else {
			err = files.Delete(ctx, i.account, i.id)
		}
		// An upscaled copy goes with the item that holds it.
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("find-refused: deleted %d media before failing: %w", deleted, err)
		}
		deleted++
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for _, t := range clearTables {
			for _, id := range others[t.table] {
				if _, err := tx.ExecContext(ctx, `DELETE FROM `+t.table+` WHERE id=?`, id); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "Deleted: %d media, %d jobs, %d Recent prompts, %d Taste discards, %d Dream cards\n",
		deleted, len(others["jobs"]), len(others["prompt_history"]), len(others["taste_discards"]), len(others["dream_cards"]))
	return nil
}
