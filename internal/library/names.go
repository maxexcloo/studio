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
// old spellings media hold of them. A record's name wins, else the card's, else the ID read as words.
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
	// The old app called the cloud models Grok.
	add("model", "grok", radiance.CloudFamily, radiance.CloudModelName(radiance.CloudFamily))
	stored, err := l.Store.MediaSpellings(ctx)
	if err != nil {
		slog.Error("Studio could not read the models and LoRAs media name", "error", err)
		return
	}
	names = append(names, spellings(names, stored)...)
	names = append(names, readable(names, stored)...)
	if err := l.Store.ReplaceLibraryNames(ctx, names); err != nil {
		slog.Error("Studio could not save the Library's names", "error", err)
	}
}

// readable names each spelling nothing else names by its ID read as words; a comma list stays as
// stored.
func readable(names []store.LibraryName, stored []store.LibraryName) []store.LibraryName {
	named := map[[2]string]bool{}
	for _, n := range names {
		named[[2]string{n.Kind, n.Alias}] = true
	}
	var out []store.LibraryName
	for _, s := range stored {
		if !named[[2]string{s.Kind, s.Alias}] && !strings.Contains(s.Alias, ",") {
			bare := strings.TrimSuffix(strings.TrimPrefix(s.Alias, "custom:"), ".safetensors")
			out = append(out, store.LibraryName{Kind: s.Kind, Alias: s.Alias, ID: s.Alias, Name: radiance.ModelName(bare)})
		}
	}
	return out
}

// spellings resolves the models and LoRAs media name that no record names as written: in any case,
// as a file name, as an old app's "custom:" profile ID, or as a name; a comma list of the models an
// old item used takes its first known one, and an unknown cloud model is the cloud's, also when an
// old app named it kind first (video-grok-imagine-1.5). Last, a model's precision (-bf16, -iq8r,
// -i8, -fast) is set aside on both sides, since Radiance serves one model at several.
func spellings(names []store.LibraryName, stored []store.LibraryName) []store.LibraryName {
	exact, folded, precise := map[[2]string]bool{}, map[[2]string]store.LibraryName{}, map[string]store.LibraryName{}
	for _, n := range names {
		exact[[2]string{n.Kind, n.Alias}] = true
		for _, key := range []string{n.Alias, n.Name} {
			if _, ok := folded[[2]string{n.Kind, strings.ToLower(key)}]; !ok && key != "" {
				folded[[2]string{n.Kind, strings.ToLower(key)}] = n
			}
		}
		if _, ok := precise[imprecise(n.Alias)]; !ok && n.Kind == "model" {
			precise[imprecise(n.Alias)] = n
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
			bare := strings.TrimPrefix(part, "custom:")
			forms := []string{part, bare, strings.TrimSuffix(part, ".safetensors")}
			for _, kind := range []string{"image", "video"} {
				if rest, ok := strings.CutPrefix(bare, kind+"-"+radiance.CloudFamily+"-"); ok {
					forms = append(forms, radiance.CloudFamily+"-"+kind+"-"+rest)
				}
			}
			for _, form := range forms {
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
		if s.Kind != "model" || len(out) > 0 && out[len(out)-1].Alias == s.Alias {
			continue
		}
		for _, part := range parts {
			if n, ok := precise[imprecise(strings.TrimPrefix(strings.TrimSpace(part), "custom:"))]; ok {
				out = append(out, store.LibraryName{Kind: s.Kind, Alias: s.Alias, ID: n.ID, Name: n.Name})
				break
			}
		}
	}
	return out
}

// imprecise is a model's spelling in lower case without the precision Radiance serves it at.
func imprecise(model string) string {
	model = strings.ToLower(model)
	for _, precision := range []string{"-bf16", "-iq8r", "-i8", "-fast"} {
		if base, ok := strings.CutSuffix(model, precision); ok {
			return base
		}
	}
	return model
}
