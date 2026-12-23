package library

import (
	"cmp"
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
// cloud models media hold. A record's name wins, else the card's, else the ID read as words. A
// model none of them names stays as stored (normalise maps old spellings to what they name now),
// and a LoRA no record names reads as the Library lists a file without one: its ID as words.
func (l library) refreshNames(ctx context.Context) {
	naming.Lock()
	defer naming.Unlock()
	var names []store.LibraryName
	add := func(kind, alias, id, name string) {
		names = append(names, store.LibraryName{Kind: kind, Alias: alias, ID: id, Name: name})
	}
	records := map[string]string{}
	type lora struct {
		id, name, base string
		aliases        []string
	}
	var loras []lora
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
			var held struct {
				Aliases []string
				Base    string
			}
			_ = json.Unmarshal(data, &held)
			if kind != modelKind {
				loras = append(loras, lora{id, name, held.Base, held.Aliases})
				continue
			}
			// A cloud model's record named by its ID is unnamed: the cloud's own name stands.
			if name == id && strings.HasPrefix(id, radiance.CloudFamily+"-") {
				name = radiance.CloudModelName(id)
			}
			records[id] = name
			for _, alias := range append([]string{id}, held.Aliases...) {
				add("model", alias, id, name)
			}
		}
		return rows.Err()
	})
	if err != nil {
		slog.Error("Studio could not read the Library's names", "error", err)
		return
	}
	// One LoRA is often made for several base models under one name, so a shared name adds its base.
	shared := map[string]int{}
	for _, r := range loras {
		shared[r.name]++
	}
	for _, r := range loras {
		name := r.name
		if shared[name] > 1 && r.base != "" {
			name += " (" + r.base + ")"
		}
		for _, alias := range append([]string{r.id}, r.aliases...) {
			add("lora", alias, r.id, name)
		}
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
						name = cmp.Or(card.Metadata.Name, radiance.ModelName(card.ID))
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
	// Cloud models are the gateway's, which Studio names by their ID.
	for _, s := range stored {
		if s.Kind == "model" && strings.HasPrefix(s.Alias, radiance.CloudFamily+"-") && !strings.Contains(s.Alias, ",") {
			add("model", s.Alias, s.Alias, radiance.CloudModelName(s.Alias))
		}
		// The insert keeps a record's own spelling, which came first.
		if s.Kind == "lora" {
			add("lora", s.Alias, s.Alias, radiance.ModelName(strings.TrimSuffix(s.Alias, ".safetensors")))
		}
	}
	if err := l.Store.ReplaceLibraryNames(ctx, names); err != nil {
		slog.Error("Studio could not save the Library's names", "error", err)
	}
}
