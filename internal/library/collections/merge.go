package collections

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Duplicates are the models that share a name, by name.
func (s *Service) Duplicates(ctx context.Context, a accounts.Account, in core.Collection) (map[string][]records.Entry, error) {
	if in.Kind != records.ModelKind {
		return nil, accounts.ErrForbidden
	}
	rows, err := records.AllVisible(ctx, s.Store, 0, in.Kind, a)
	if err != nil {
		return nil, err
	}
	groups := map[string][]records.Entry{}
	for _, r := range rows {
		key := strings.ToLower(strings.TrimSpace(r.Name))
		groups[key] = append(groups[key], r)
	}
	for name, group := range groups {
		if len(group) < 2 {
			delete(groups, name)
		}
	}
	return groups, nil
}

type mergeEntry struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

type mergeForm struct {
	core.Collection
	Target  mergeEntry   `json:"target"`
	Sources []mergeEntry `json:"sources"`
}

// Merge folds duplicate models into one record, which answers to their IDs from then on.
func (s *Service) Merge(ctx context.Context, a accounts.Account, form mergeForm) (records.Entry, error) {
	kind := form.Kind
	if a.Role != accounts.Administrator || kind != records.ModelKind {
		return records.Entry{}, accounts.ErrForbidden
	}
	seen := map[string]bool{form.Target.ID: true}
	if form.Target.ID == "" || form.Target.Version <= 0 || len(form.Sources) == 0 || len(form.Sources) > 20 {
		return records.Entry{}, records.ErrInvalid
	}
	for _, source := range form.Sources {
		if source.ID == "" || source.Version <= 0 || seen[source.ID] {
			return records.Entry{}, records.ErrInvalid
		}
		seen[source.ID] = true
	}
	var saved records.Entry
	removed := []records.Entry{}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		read := func(ref mergeEntry) (records.Entry, error) {
			item, err := records.Scan(tx.QueryRowContext(ctx, "SELECT "+records.Fields+` FROM library_items WHERE owner_id=0
				AND kind=? AND id=? AND version=? AND (? OR uncensored=0)`,
				kind, ref.ID, ref.Version, a.Access.Features["uncensoredModels"]))
			if errors.Is(err, sql.ErrNoRows) {
				return item, records.ErrConflict
			}
			return item, err
		}
		target, err := read(form.Target)
		if err != nil {
			return err
		}
		var canonical map[string]json.RawMessage
		if err := json.Unmarshal(target.Data, &canonical); err != nil {
			return err
		}
		data := map[string]json.RawMessage{}
		for _, source := range form.Sources {
			item, err := read(source)
			if err != nil {
				return err
			}
			removed = append(removed, item)
			target.Uncensored = target.Uncensored || item.Uncensored
			var values map[string]json.RawMessage
			if err := json.Unmarshal(item.Data, &values); err != nil {
				return err
			}
			if kind == records.ModelKind && string(values["kind"]) != string(canonical["kind"]) {
				return records.ErrInvalid
			}
			maps.Copy(data, values)
		}
		maps.Copy(data, canonical)
		// What media made with a merged record holds keeps resolving to the one it merged into.
		var aliases []string
		for _, e := range append([]records.Entry{target}, removed...) {
			var held struct{ Aliases []string }
			_ = json.Unmarshal(e.Data, &held)
			aliases = append(aliases, held.Aliases...)
			if e.ID != target.ID {
				aliases = append(aliases, e.ID)
			}
		}
		if slices.Sort(aliases); len(aliases) > 0 {
			data["aliases"], _ = json.Marshal(slices.Compact(aliases))
		}
		target.Data, err = json.Marshal(data)
		if err != nil {
			return err
		}
		saved, err = records.Save(ctx, tx, target, a.ID)
		if err != nil {
			return err
		}
		for _, r := range removed {
			if _, err := tx.ExecContext(ctx, "DELETE FROM library_items WHERE owner_id=0 AND kind=? AND id=?", kind, r.ID); err != nil {
				return err
			}
			if kind == records.ModelKind {
				if _, err := tx.ExecContext(ctx, "DELETE FROM restricted_models WHERE model=?", r.ID); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return records.Entry{}, plugin.Missing(err, records.NotFound)
	}
	s.Changed(ctx, core.ItemSaved, saved)
	for _, r := range removed {
		s.Changed(ctx, core.ItemDeleted, r)
	}
	records.HideVersion(a, &saved)
	return saved, nil
}
