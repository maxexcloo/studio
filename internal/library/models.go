package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/library/names"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
)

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
			if err := amend(ctx, tx, v.Kind, v.Model, records.VersionKey, v.Version, false); err != nil {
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
	rows, err := tx.QueryContext(ctx, "SELECT id FROM library_items WHERE owner_id=0 AND kind=? AND data->>'$.kind' IN ('image','video')", records.ModelKind)
	if err != nil {
		return err
	}
	ids, err := database.Collect(rows, func(rows *sql.Rows) (id string, err error) { return id, rows.Scan(&id) })
	if err != nil {
		return err
	}
	for _, id := range ids {
		if !use[id] && (listed || strings.Contains(names.Fold(id), unconfirmed)) {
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
	e, err := records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+" FROM library_items WHERE owner_id=0 AND kind=? AND id=?", records.ModelKind, id))
	if errors.Is(err, sql.ErrNoRows) {
		e = records.Entry{Kind: records.ModelKind, ID: id, Name: radiance.CloudModelName(id), Uncensored: models.NamedUncensored(id), Review: true}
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
	if err := records.SetData(&e, key, value); err != nil {
		return err
	}
	saved, err := records.Save(ctx, tx, e, 0)
	if err != nil || e.Version == 0 {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE library_items SET reviewed_version=version WHERE owner_id=0 AND kind=? AND id=? AND reviewed_version=?`, records.ModelKind, id, saved.Version-1)
	return err
}
