package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"path/filepath"
	"slices"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
)

// syncModels drops the Library records of models gone from Radiance, reading the fleet file first.
func (l library) syncModels(ctx context.Context) {
	f, err := l.Agent.Fleet(ctx)
	if err != nil {
		slog.Warn("Studio could not read Radiance's fleet file to drop records of removed models", "error", err)
		return
	}
	l.loaded.CompareAndSwap(nil, f.Version)
	l.pruneModels(ctx, f)
}

// pruneModels deletes the Library records of models neither the fleet file nor Radiance's model
// list names. Only a model Radiance has listed with a card is Radiance's, so Cloud models' records
// stay; media made with a model keeps it by name.
func (l library) pruneModels(ctx context.Context, f agent.Fleet) {
	raw, partial, err := l.Radiance.ListModels(ctx)
	var listed struct{ Data []struct{ ID string } }
	if err == nil {
		err = json.Unmarshal(raw, &listed)
	}
	if err != nil {
		slog.Warn("Studio could not read Radiance's models to drop records of removed models", "error", err)
		return
	}
	// An empty list is a Radiance or file still starting, not a fleet without models, and a partial
	// one lacks a server's models.
	if partial || len(f.Models) == 0 || len(listed.Data) == 0 {
		return
	}
	present := map[string]bool{}
	for _, m := range listed.Data {
		present[m.ID] = true
	}
	for _, m := range f.Models {
		present[m.Name] = true
		for _, name := range slices.Concat(m.Aliases, m.Pool) {
			present[name] = true
		}
	}
	known, err := l.Store.Models.ModelCapabilities(ctx)
	if err != nil {
		slog.Error("Studio could not read the models Radiance listed", "error", err)
		return
	}
	for id, capabilities := range known {
		if present[id] || capabilities == nil {
			continue
		}
		e := records.Entry{Kind: records.ModelKind, ID: id}
		err := l.Store.Write(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRowContext(ctx, `DELETE FROM library_items WHERE owner_id=0 AND kind=? AND id=?
				RETURNING version`, records.ModelKind, id).Scan(&e.Version); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "DELETE FROM restricted_models WHERE model=?", id)
			return err
		})
		switch {
		case errors.Is(err, sql.ErrNoRows):
		case err != nil:
			slog.Error("Studio could not drop the record of a removed model", "model", id, "error", err)
		default:
			slog.Info("Studio dropped the Library record of a model gone from Radiance", "model", id)
			l.Changed(ctx, core.ItemDeleted, e)
		}
	}
}

// referenced maps the model files a fleet entry or one of its variants loads to that entry's name,
// by the path Radiance sees, which studio-agent's listing reports as each file's path.
func referenced(f agent.Fleet) map[string]string {
	files := map[string]string{}
	for _, m := range f.Models {
		if m.Model != "" {
			files[filepath.Clean(m.Model)] = m.Name
		}
		for _, variant := range m.Variants {
			if model, ok := variant["model"].(string); ok && model != "" {
				files[filepath.Clean(model)] = m.Name
			}
		}
	}
	return files
}
