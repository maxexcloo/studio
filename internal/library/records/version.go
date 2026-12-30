package records

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// VersionKey is a model record's Uncensored Version: the model that stands in for it where an account
// prefers uncensored ones (settings.UncensoredVersions).
const VersionKey = "uncensoredVersion"

// HideVersion takes a model record's Uncensored Version out of what an account without Uncensored
// Models reads.
func HideVersion(a accounts.Account, e *Entry) {
	if e.Kind != ModelKind || a.Access.Features["uncensoredModels"] {
		return
	}
	if data := map[string]json.RawMessage{}; json.Unmarshal(e.Data, &data) == nil && data[VersionKey] != nil {
		delete(data, VersionKey)
		e.Data, _ = json.Marshal(data)
	}
}

// KeepVersion puts the Uncensored Version a record has into what an account that wasn't shown it saves.
func KeepVersion(ctx context.Context, tx *sql.Tx, a accounts.Account, e *Entry) error {
	if e.Kind != ModelKind || a.Access.Features["uncensoredModels"] {
		return nil
	}
	HideVersion(a, e)
	var version string
	err := tx.QueryRowContext(ctx, "SELECT coalesce(data->>'$."+VersionKey+"','') FROM library_items WHERE owner_id=? AND kind=? AND id=?", e.Owner, e.Kind, e.ID).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) || err == nil && version == "" {
		return nil
	}
	if err != nil {
		return err
	}
	return SetData(e, VersionKey, version)
}

// SetData sets one key of a record's data.
func SetData(e *Entry, key string, value any) error {
	data := map[string]json.RawMessage{}
	if err := json.Unmarshal(e.Data, &data); err != nil {
		return err
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	data[key] = raw
	e.Data, err = json.Marshal(data)
	return err
}
