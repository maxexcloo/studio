package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// collection is a route's kind of record.
type collection struct {
	Kind string `json:"-" path:"kind"`
}

func (l library) duplicates(ctx context.Context, a accounts.Account, in collection) (map[string][]Entry, error) {
	if in.Kind != modelKind {
		return nil, accounts.ErrForbidden
	}
	rows, err := allVisible(ctx, l.Store, 0, in.Kind, a)
	if err != nil {
		return nil, err
	}
	groups := map[string][]Entry{}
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
	collection
	Target  mergeEntry   `json:"target"`
	Sources []mergeEntry `json:"sources"`
}

func (l library) merge(ctx context.Context, a accounts.Account, form mergeForm) (Entry, error) {
	kind := form.Kind
	if a.Role != accounts.Administrator || kind != modelKind {
		return Entry{}, accounts.ErrForbidden
	}
	seen := map[string]bool{form.Target.ID: true}
	if form.Target.ID == "" || form.Target.Version <= 0 || len(form.Sources) == 0 || len(form.Sources) > 20 {
		return Entry{}, errInvalid
	}
	for _, source := range form.Sources {
		if source.ID == "" || source.Version <= 0 || seen[source.ID] {
			return Entry{}, errInvalid
		}
		seen[source.ID] = true
	}
	var saved Entry
	removed := []Entry{}
	err := l.Store.Write(ctx, func(tx *sql.Tx) error {
		read := func(ref mergeEntry) (Entry, error) {
			item, err := scan(tx.QueryRowContext(ctx, "SELECT "+fields+` FROM library_items WHERE owner_id=0
				AND kind=? AND id=? AND version=? AND (? OR uncensored=0)`,
				kind, ref.ID, ref.Version, a.Access.Features["uncensoredModels"]))
			if errors.Is(err, sql.ErrNoRows) {
				return item, errConflict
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
			if kind == modelKind && string(values["kind"]) != string(canonical["kind"]) {
				return errInvalid
			}
			maps.Copy(data, values)
		}
		maps.Copy(data, canonical)
		// What media made with a merged record holds keeps resolving to the one it merged into.
		var aliases []string
		for _, e := range append([]Entry{target}, removed...) {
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
		saved, err = save(ctx, tx, target, a.ID)
		if err != nil {
			return err
		}
		for _, r := range removed {
			if _, err := tx.ExecContext(ctx, "DELETE FROM library_items WHERE owner_id=0 AND kind=? AND id=?", kind, r.ID); err != nil {
				return err
			}
			if kind == modelKind {
				if _, err := tx.ExecContext(ctx, "DELETE FROM restricted_models WHERE model=?", r.ID); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return Entry{}, plugin.Missing(err, notFound)
	}
	l.changed(ctx, itemSaved, saved)
	for _, r := range removed {
		l.changed(ctx, itemDeleted, r)
	}
	hideVersion(a, &saved)
	return saved, nil
}
