package store

import (
	"context"
	"database/sql"
)

func (s *Store) ImportMedia(ctx context.Context, key, legacyID string, item *Media) (string, error) {
	var previous string
	if item.Source == "" {
		item.Source = "generation"
	}
	err := s.Write(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, "SELECT path FROM media WHERE legacy_key=?", key).Scan(&previous)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,title,notes,verdict,legacy_key,legacy_item_id,source)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,nullif(?,''),?) ON CONFLICT(legacy_key) DO UPDATE SET
			account_id=excluded.account_id,kind=excluded.kind,path=excluded.path,width=excluded.width,height=excluded.height,
			duration=excluded.duration,mime=excluded.mime,prompt=excluded.prompt,model=excluded.model,params=excluded.params,
			set_id=excluded.set_id,created_at=excluded.created_at,title=excluded.title,notes=excluded.notes,legacy_item_id=excluded.legacy_item_id,source=excluded.source,
			verdict=CASE WHEN EXISTS(SELECT 1 FROM media_verdicts WHERE media_id=media.id) THEN media.verdict ELSE excluded.verdict END
			RETURNING id`, item.AccountID, item.Kind, item.Path, item.Width, item.Height, item.Duration, item.MIME, item.Prompt, item.Model,
			string(item.Params), item.SetID, item.CreatedAt, item.Title, item.Notes, item.Verdict, key, legacyID, item.Source).Scan(&item.ID)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM media_garbage WHERE path=?", item.Path); err != nil {
			return err
		}
		if previous != "" && previous != item.Path {
			_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO media_garbage VALUES (?)", previous)
			return err
		}
		return nil
	})
	return previous, err
}
