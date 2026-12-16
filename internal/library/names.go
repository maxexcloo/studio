package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"sync"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// naming keeps one rebuild of the names at a time, so the last one written is the newest.
var naming sync.Mutex

// refreshNames rebuilds every spelling media may hold of a model or LoRA: each record's ID and
// aliases, a LoRA's file name, and from Radiance's cards each model and each pool's members, which
// name the pool. A record's name wins, else the card's.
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
			if k == "lora" {
				add(k, id+".safetensors", id, name)
			}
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
	if err := l.Store.ReplaceLibraryNames(ctx, names); err != nil {
		slog.Error("Studio could not save the Library's names", "error", err)
	}
}
