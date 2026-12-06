package compare

import (
	"cmp"
	"context"
	"database/sql"
	"io/fs"

	"github.com/maxexcloo/studio/internal/store"
)

// Migrate prepares the plugin's tables for an import, which may run without the plugin enabled.
func Migrate(ctx context.Context, db *store.Store) error {
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	return db.MigratePlugin(ctx, "compare", files)
}

// Imported is a legacy comparison of existing media, keyed by its legacy ID.
type Imported struct {
	Key, Title, Rating string
	Account, CreatedAt int64
	WinnerID           *int64
	MediaIDs           []int64
	Labels             []string
}

// Import records legacy comparisons as comparisons of their media, replacing their earlier
// imports' variants; a comparison Studio archived stays archived.
func Import(ctx context.Context, db *store.Store, records []Imported) error {
	if err := Migrate(ctx, db); err != nil {
		return err
	}
	for _, c := range records {
		items := make([]store.Media, len(c.MediaIDs))
		requests := make([]string, len(c.MediaIDs))
		for n, id := range c.MediaIDs {
			item, err := db.Media(ctx, c.Account, id)
			if err != nil {
				return err
			}
			items[n], requests[n] = item, mediaRequest(item)
		}
		err := db.Write(ctx, func(tx *sql.Tx) error {
			var id int64
			err := tx.QueryRowContext(ctx, `INSERT INTO comparisons(account_id,title,prompt,rating,winner_id,created_at,legacy_key)
				VALUES (?,?,?,?,?,?,?) ON CONFLICT(legacy_key) DO UPDATE SET account_id=excluded.account_id,title=excluded.title,
				prompt=excluded.prompt,rating=excluded.rating,winner_id=excluded.winner_id,created_at=excluded.created_at RETURNING id`,
				c.Account, cmp.Or(c.Title, items[0].Title, "Comparison"), items[0].Prompt, c.Rating, c.WinnerID, c.CreatedAt, c.Key).Scan(&id)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM comparison_variants WHERE comparison_id=?", id); err != nil {
				return err
			}
			for n, item := range items {
				_, err := tx.ExecContext(ctx, `INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,media_id)
					VALUES (?,?,?,?,?,?,?)`, id, n, c.Labels[n], item.Kind, item.Model, requests[n], item.ID)
				if err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}
