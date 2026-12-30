package profile

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// forget resets what Studio learnt for account, keeping the person's preferences unless clear is
// set, and always the patterns they removed, so none of those is learnt again.
func (s *Service) forget(ctx context.Context, account int64, clear bool) error {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		statements := []string{
			"DELETE FROM taste_asks WHERE account_id=?1",
			"DELETE FROM taste_ask_aliases WHERE account_id=?1",
			// Refused tidy-ups stay refused.
			"DELETE FROM taste_suggestions WHERE account_id=?1 AND status<>'refused'",
			"DELETE FROM taste_discards WHERE account_id=?1",
			"DELETE FROM taste_ratings WHERE account_id=?1",
			"DELETE FROM taste_themes WHERE account_id=?1",
			"DELETE FROM taste_vectors WHERE account_id=?1",
			`INSERT INTO taste_resets(account_id,verdict_cursor,reset_at) VALUES (?1, coalesce(
				(SELECT seq FROM sqlite_sequence WHERE name='media_verdicts'), 0), CAST(unixepoch('subsec')*1000 AS INTEGER))
				ON CONFLICT(account_id) DO UPDATE SET verdict_cursor=excluded.verdict_cursor,reset_at=excluded.reset_at`,
		}
		if clear {
			statements = append(statements, "DELETE FROM taste_profiles WHERE account_id=?1", "DELETE FROM taste_notes WHERE account_id=?1",
				"DELETE FROM taste_suggestions WHERE account_id=?1", "DELETE FROM taste_seen WHERE account_id=?1")
		}
		for _, statement := range statements {
			if _, err := tx.ExecContext(ctx, statement, account); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		action := "reset"
		if clear {
			action = "cleared"
		}
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: action})
	}
	return err
}

func (s *Service) ResetLearnt(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, s.forget(ctx, a.ID, false)
}

func (s *Service) ClearProfile(ctx context.Context, a accounts.Account, _ plugin.None) (plugin.None, error) {
	return plugin.None{}, s.forget(ctx, a.ID, true)
}
