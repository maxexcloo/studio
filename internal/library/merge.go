package library

import (
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) duplicates(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	owner, ok := l.scope(kind, a)
	if !ok || kind != modelKind {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	rows, err := allVisible(r.Context(), l.Store, owner, kind, a)
	if !plugin.Respond(w, err, notFound) {
		return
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
	plugin.JSON(w, 200, groups)
}

type mergeEntry struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

func (l library) merge(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	if a.Role != store.Administrator || kind != modelKind {
		plugin.Respond(w, store.ErrForbidden, notFound)
		return
	}
	var form struct {
		Target  mergeEntry   `json:"target"`
		Sources []mergeEntry `json:"sources"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	seen := map[string]bool{form.Target.ID: true}
	if form.Target.ID == "" || form.Target.Version <= 0 || len(form.Sources) == 0 || len(form.Sources) > 20 {
		plugin.Respond(w, errInvalid, notFound)
		return
	}
	for _, source := range form.Sources {
		if source.ID == "" || source.Version <= 0 || seen[source.ID] {
			plugin.Respond(w, errInvalid, notFound)
			return
		}
		seen[source.ID] = true
	}
	ctx := r.Context()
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
	if plugin.Respond(w, err, notFound) {
		l.changed(ctx, "item.saved", saved)
		for _, r := range removed {
			l.changed(ctx, "item.deleted", r)
		}
		plugin.JSON(w, 200, saved)
	}
}
