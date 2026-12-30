package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
)

// versionKey is a model record's Uncensored Version: the model that stands in for it where an account
// prefers uncensored ones (settings.UncensoredVersions).
const versionKey = "uncensoredVersion"

// hideVersion takes a model record's Uncensored Version out of what an account without Uncensored
// Models reads.
func hideVersion(a accounts.Account, e *Entry) {
	if e.Kind != modelKind || a.Access.Features["uncensoredModels"] {
		return
	}
	if data := map[string]json.RawMessage{}; json.Unmarshal(e.Data, &data) == nil && data[versionKey] != nil {
		delete(data, versionKey)
		e.Data, _ = json.Marshal(data)
	}
}

// keepVersion puts the Uncensored Version a record has into what an account that wasn't shown it saves.
func keepVersion(ctx context.Context, tx *sql.Tx, a accounts.Account, e *Entry) error {
	if e.Kind != modelKind || a.Access.Features["uncensoredModels"] {
		return nil
	}
	hideVersion(a, e)
	var version string
	err := tx.QueryRowContext(ctx, "SELECT coalesce(data->>'$."+versionKey+"','') FROM library_items WHERE owner_id=? AND kind=? AND id=?", e.Owner, e.Kind, e.ID).Scan(&version)
	if errors.Is(err, sql.ErrNoRows) || err == nil && version == "" {
		return nil
	}
	if err != nil {
		return err
	}
	return setData(e, versionKey, version)
}

func setData(e *Entry, key string, value any) error {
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

const (
	// versionsSetting is what migration 168 leaves of the old uncensored defaults.
	versionsSetting = "model-versions"
	// dreamTaken marks Dream's old list as read.
	dreamTaken = "dream-models-taken"
	// unconfirmed is the model that stayed out of Dream whatever Library said, until its record could.
	unconfirmed = "minimax-h3-image"
)

// TakeModels moves two old settings onto Library's model records once: the uncensored defaults that
// went before standard ones become each standard model's Uncensored Version, and the list of Dream's
// models (dreams, where dreaming says studio.yaml held one, else listKey's as saved in the app)
// becomes each model's Use in Dream. A model without a record gets a reviewed one. A Studio with no
// list keeps Dream on every local model but the one it always left out.
func TakeModels(ctx context.Context, db *store.Store, listKey string, dreams []string, dreaming bool) error {
	return db.Write(ctx, func(tx *sql.Tx) error {
		read := func(key string, target any) (bool, error) {
			var raw string
			err := tx.QueryRowContext(ctx, "SELECT value FROM studio_settings WHERE key=?", key).Scan(&raw)
			if errors.Is(err, sql.ErrNoRows) {
				return false, nil
			}
			return err == nil, cmp.Or(err, json.Unmarshal([]byte(raw), target))
		}
		var versions []struct{ Kind, Model, Version string }
		if _, err := read(versionsSetting, &versions); err != nil {
			return err
		}
		for _, v := range versions {
			if err := amend(ctx, tx, v.Kind, v.Model, versionKey, v.Version, false); err != nil {
				return err
			}
		}
		var taken bool
		if _, err := read(dreamTaken, &taken); err != nil {
			return err
		}
		if !taken {
			if !dreaming {
				var err error
				if dreaming, err = read(listKey, &dreams); err != nil {
					return err
				}
			}
			if err := takeDreams(ctx, tx, dreams, dreaming && len(dreams) > 0); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO studio_settings(key,value) VALUES (?,'true')", dreamTaken); err != nil {
				return err
			}
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM studio_settings WHERE key IN (?,?)", versionsSetting, listKey)
		return err
	})
}

func takeDreams(ctx context.Context, tx *sql.Tx, dreams []string, listed bool) error {
	use := map[string]bool{}
	for _, id := range dreams {
		use[id] = true
		if err := amend(ctx, tx, radiance.HostedKind(id), id, "dream", true, true); err != nil {
			return err
		}
	}
	rows, err := tx.QueryContext(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind=? AND data->>'$.kind' IN ('image','video')", modelKind)
	if err != nil {
		return err
	}
	ids, err := database.Collect(rows, func(rows *sql.Rows) (id string, err error) { return id, rows.Scan(&id) })
	if err != nil {
		return err
	}
	for _, id := range ids {
		if !use[id] && (listed || strings.Contains(fold(id), unconfirmed)) {
			if err := amend(ctx, tx, "", id, "dream", false, false); err != nil {
				return err
			}
		}
	}
	return nil
}

// amend sets a key of a model's record that hasn't it, or has replace, keeping the record's review, or
// makes a reviewed record holding it. A model whose kind nothing says is left as an image model's.
func amend(ctx context.Context, tx *sql.Tx, kind, id, key string, value any, replace bool) error {
	e, err := scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM library_items WHERE owner_id=0 AND kind=? AND id=?", modelKind, id))
	if errors.Is(err, sql.ErrNoRows) {
		e = Entry{Kind: modelKind, ID: id, Name: radiance.CloudModelName(id), Uncensored: models.NamedUncensored(id), Review: true}
		e.Data, _ = json.Marshal(map[string]string{"kind": cmp.Or(kind, "image")})
	} else if err != nil {
		return err
	}
	var held map[string]json.RawMessage
	if err := json.Unmarshal(e.Data, &held); err != nil {
		return err
	}
	if held[key] != nil && !replace {
		return nil
	}
	if err := setData(&e, key, value); err != nil {
		return err
	}
	saved, err := save(ctx, tx, e, 0)
	if err != nil || e.Version == 0 {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE library_items SET reviewed_version=version WHERE owner_id=0 AND kind=? AND id=? AND reviewed_version=?`, modelKind, id, saved.Version-1)
	return err
}
