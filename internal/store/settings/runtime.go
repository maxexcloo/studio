package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"os"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// ErrStale is a settings change made over a version that has since changed.
var ErrStale = errors.New("The setting changed since you read it; read it again")

// Setting reads an administrator's runtime setting into target, leaving it unchanged when unset,
// and returns its version, 0 while unset.
func (s *Store) Setting(ctx context.Context, key string, target any) (int64, error) {
	return setting(ctx, s.db.ReadDB, key, target)
}

// setting is Setting read through db, a pool or a transaction.
func setting(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, key string, target any) (int64, error) {
	var raw string
	var version int64
	err := db.QueryRowContext(ctx, "SELECT value,version FROM studio_settings WHERE key=?", key).Scan(&raw, &version)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return version, json.Unmarshal([]byte(raw), target)
}

// SaveSetting saves an administrator's runtime setting. Given a version, it saves only over that
// version and otherwise fails with ErrStale.
func (s *Store) SaveSetting(ctx context.Context, actor int64, key string, value any, version *int64) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		if version != nil {
			var current int64
			if err := tx.QueryRowContext(ctx, "SELECT coalesce((SELECT version FROM studio_settings WHERE key=?),0)", key).Scan(&current); err != nil {
				return err
			}
			if current != *version {
				return ErrStale
			}
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO studio_settings(key,value) VALUES (?,?)
			ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=version+1`, key, string(raw))
		return err
	})
}

// All reads every stored runtime setting as JSON by key.
func (s *Store) All(ctx context.Context) (map[string]json.RawMessage, error) {
	return readSettings(ctx, s.db.ReadDB)
}

// StoredSettings reads the settings in the database at path as it stands, without migrating it.
// A path with no database has none.
func StoredSettings(ctx context.Context, path string) (map[string]json.RawMessage, error) {
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	db, err := database.OpenUnmigrated(path)
	if err != nil {
		return nil, err
	}
	defer db.Close()
	return readSettings(ctx, db)
}

func readSettings(ctx context.Context, db database.Querier) (map[string]json.RawMessage, error) {
	rows, err := db.QueryContext(ctx, "SELECT key,value FROM studio_settings")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]json.RawMessage{}
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return nil, err
		}
		out[key] = json.RawMessage(value)
	}
	return out, rows.Err()
}

// KeepSettings stores runtime settings as Studio's own record of them, without an actor.
func (s *Store) KeepSettings(ctx context.Context, values map[string]json.RawMessage) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for key, value := range values {
			if _, err := tx.ExecContext(ctx, `INSERT INTO studio_settings(key,value) VALUES (?,?)
				ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=version+1`, key, string(value)); err != nil {
				return err
			}
		}
		return nil
	})
}

// ForgetSettings drops runtime settings that have no more use, without an actor.
func (s *Store) ForgetSettings(ctx context.Context, keys []string) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		for _, key := range keys {
			if _, err := tx.ExecContext(ctx, "DELETE FROM studio_settings WHERE key=?", key); err != nil {
				return err
			}
		}
		return nil
	})
}

// ClearSetting removes an administrator's runtime setting.
func (s *Store) ClearSetting(ctx context.Context, actor int64, key string) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if err := accounts.RequireAdmin(ctx, tx, actor); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM studio_settings WHERE key=?", key)
		return err
	})
}

// DreamHoldKey is the setting there while an administrator pauses Dream for every account.
const DreamHoldKey = "dream-hold"

// SetDreamHold pauses or resumes Dream for every account, leaving each account's own pause as it is.
func (s *Store) SetDreamHold(ctx context.Context, held bool) error {
	query := `DELETE FROM studio_settings WHERE key=?`
	if held {
		query = `INSERT OR IGNORE INTO studio_settings(key,value) VALUES (?,'true')`
	}
	_, err := s.db.WriteDB.ExecContext(ctx, query, DreamHoldKey)
	return err
}
