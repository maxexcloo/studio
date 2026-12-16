package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// naming keeps one rebuild of the names at a time, so the last one written is the newest.
var naming sync.Mutex

// refreshNames rebuilds every spelling media may hold of a model or LoRA: each record's ID and
// aliases, from Radiance's cards each model and each pool's members, which name the pool, and the
// old spellings media hold of them. A record's name wins, else the card's.
func (l library) refreshNames(ctx context.Context) {
	naming.Lock()
	defer naming.Unlock()
	var names []store.LibraryName
	add := func(kind, alias, id, name string) {
		names = append(names, store.LibraryName{Kind: kind, Alias: alias, ID: id, Name: name})
	}
	records := map[string]string{}
	err := l.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind, id, name, data FROM library_items WHERE owner_id=0 AND kind IN (?, 'loras')", modelKind)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var kind, id, name string
			var data []byte
			if err := rows.Scan(&kind, &id, &name, &data); err != nil {
				return err
			}
			var held struct{ Aliases []string }
			_ = json.Unmarshal(data, &held)
			k := "lora"
			if kind == modelKind {
				k, records[id] = "model", name
			}
			add(k, id, id, name)
			for _, alias := range held.Aliases {
				add(k, alias, id, name)
			}
		}
		return rows.Err()
	})
	if err != nil {
		slog.Error("Studio could not read the Library's names", "error", err)
		return
	}
	// Without Radiance's cards, models keep the names their records give until it answers.
	if raw, err := l.Radiance.Models(ctx); err == nil {
		var catalogue struct{ Data []radiance.Model }
		if json.Unmarshal(raw, &catalogue) == nil {
			// Pools go first, so a member names its pool rather than itself.
			for _, pools := range []bool{true, false} {
				for _, card := range catalogue.Data {
					if card.Virtual != pools {
						continue
					}
					name, recorded := records[card.ID]
					if !recorded {
						name = card.Metadata.Name
					}
					for _, alias := range append([]string{card.ID}, card.Pool...) {
						if _, own := records[alias]; alias == card.ID || !own {
							add("model", alias, card.ID, name)
						}
					}
				}
			}
		}
	}
	add("model", radiance.CloudFamily, radiance.CloudFamily, radiance.CloudModelName(radiance.CloudFamily))
	stored, err := l.Store.MediaSpellings(ctx)
	if err != nil {
		slog.Error("Studio could not read the models and LoRAs media name", "error", err)
		return
	}
	names = append(names, spellings(names, stored)...)
	if err := l.Store.ReplaceLibraryNames(ctx, names); err != nil {
		slog.Error("Studio could not save the Library's names", "error", err)
	}
}

// spellings resolves the models and LoRAs media name that no record names as written: in any case,
// as a file name, as an old app's "custom:" profile ID, or as a name; a comma list of the models an
// old item used takes its first known one, and an unknown cloud model is the cloud's.
func spellings(names []store.LibraryName, stored []store.LibraryName) []store.LibraryName {
	exact, folded := map[[2]string]bool{}, map[[2]string]store.LibraryName{}
	for _, n := range names {
		exact[[2]string{n.Kind, n.Alias}] = true
		for _, key := range []string{n.Alias, n.Name} {
			if _, ok := folded[[2]string{n.Kind, strings.ToLower(key)}]; !ok && key != "" {
				folded[[2]string{n.Kind, strings.ToLower(key)}] = n
			}
		}
	}
	var out []store.LibraryName
	for _, s := range stored {
		if exact[[2]string{s.Kind, s.Alias}] {
			continue
		}
		parts := []string{s.Alias}
		if s.Kind == "model" {
			parts = strings.Split(s.Alias, ",")
		}
	find:
		for _, part := range parts {
			part = strings.ToLower(strings.TrimSpace(part))
			for _, form := range []string{part, strings.TrimPrefix(part, "custom:"), strings.TrimSuffix(part, ".safetensors")} {
				if n, ok := folded[[2]string{s.Kind, form}]; ok {
					out = append(out, store.LibraryName{Kind: s.Kind, Alias: s.Alias, ID: n.ID, Name: n.Name})
					break find
				}
				if s.Kind == "model" && strings.HasPrefix(form, radiance.CloudFamily+"-") {
					out = append(out, store.LibraryName{Kind: s.Kind, Alias: s.Alias, ID: form, Name: radiance.CloudModelName(form)})
					break find
				}
			}
		}
	}
	return out
}
