package records

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

// EntryVersion is a record as one of its versions had it.
type EntryVersion struct {
	Entry
	SavedAt int64 `json:"savedAt"`
	// SavedBy names the account that saved the version; it is empty for Studio's own and older saves.
	SavedBy string `json:"savedBy"`
}

func scanVersion(row interface{ Scan(...any) error }) (EntryVersion, error) {
	var v EntryVersion
	var data string
	e := &v.Entry
	err := row.Scan(&e.Owner, &e.Kind, &e.ID, &e.Name, &e.Description, &data, &e.Uncensored, &e.Version, &v.SavedAt, &v.SavedBy)
	e.Data = json.RawMessage(data)
	return v, err
}

// Versions are up to limit of a record's versions an account may see, newest first, from before a version on
// where one is given.
func Versions(ctx context.Context, tx *sql.Tx, a accounts.Account, owner int64, kind, id string, before int64, limit int) ([]EntryVersion, error) {
	// A record marked uncensored hides the versions saved before it was.
	var hidden bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM library_items WHERE owner_id=? AND kind=? AND id=? AND uncensored=1 AND NOT ?)`,
		owner, kind, id, a.Access.Features["uncensoredModels"]).Scan(&hidden); err != nil || hidden {
		return []EntryVersion{}, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+fields+`,saved_at,coalesce((SELECT name FROM accounts WHERE id=saved_by),'')
		FROM library_item_versions WHERE owner_id=? AND kind=? AND id=? AND (uncensored=0 OR ?)
		AND (?=0 OR version<?) ORDER BY version DESC LIMIT ?`, owner, kind, id, a.Access.Features["uncensoredModels"], before, before, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (EntryVersion, error) {
		v, err := scanVersion(rows)
		HideVersion(a, &v.Entry)
		return v, err
	})
}

// VersionAt is a record as it was at a version an account may see, or sql.ErrNoRows.
func VersionAt(ctx context.Context, tx *sql.Tx, a accounts.Account, owner int64, kind, id string, version int64) (Entry, error) {
	return scan(tx.QueryRowContext(ctx, "SELECT "+fields+` FROM library_item_versions
		WHERE owner_id=? AND kind=? AND id=? AND version=? AND (uncensored=0 OR ?)`,
		owner, kind, id, version, a.Access.Features["uncensoredModels"]))
}
