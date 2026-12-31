package references

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/models"
)

// naming keeps one rebuild of the names at a time, so the last one written is the newest.
var naming sync.Mutex

// refreshNames rebuilds every spelling media may hold of a model or LoRA: each record's ID and
// aliases, from Radiance's cards each model and each pool's members, which name the pool, and the
// cloud models media hold. A record's name wins, else the card's, else the ID read as words, as
// for a model since removed (normalise maps old spellings to what they name now) and a LoRA no
// record names.
func (s *Service) refreshNames(ctx context.Context) {
	naming.Lock()
	defer naming.Unlock()
	var names []models.LibraryName
	add := func(kind, alias, id, name string) {
		names = append(names, models.LibraryName{Kind: kind, Alias: alias, ID: id, Name: name})
	}
	saved := map[string]string{}
	err := s.store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind, id, name, data FROM library_items WHERE owner_id=0 AND kind IN (?, 'loras')", records.ModelKind)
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
			if kind != records.ModelKind {
				for _, alias := range append([]string{id}, held.Aliases...) {
					names = append(names, models.LibraryName{Kind: "lora", Alias: alias, ID: id, Name: name, Base: held.Base})
				}
				continue
			}
			// A cloud model's record named by its ID is unnamed: the cloud's own name stands.
			if name == id && modelnames.HostedFamily(id) != "" {
				name = modelnames.FromCloudID(id)
			}
			saved[id] = name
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
	// Without Radiance's cards, models keep the names their records give until it answers.
	if raw, err := s.radiance.Models(ctx); err == nil {
		var catalogue struct{ Data []radiance.Model }
		if json.Unmarshal(raw, &catalogue) == nil {
			// Pools go first, so a member names its pool rather than itself.
			for _, pools := range []bool{true, false} {
				for _, card := range catalogue.Data {
					if card.Virtual != pools {
						continue
					}
					name, recorded := saved[card.ID]
					if !recorded {
						name = cmp.Or(card.Metadata.Name, modelnames.FromID(card.ID))
					}
					for _, alias := range append([]string{card.ID}, card.Pool...) {
						if _, own := saved[alias]; alias == card.ID || !own {
							add("model", alias, card.ID, name)
						}
					}
				}
			}
		}
	}
	for _, family := range modelnames.HostedFamilies() {
		add("model", family, family, modelnames.FromCloudID(family))
	}
	stored, err := s.store.Models.MediaSpellings(ctx)
	if err != nil {
		slog.Error("Studio could not read the models and LoRAs media name", "error", err)
		return
	}
	// A model no record or card names reads as its ID in words: the gateway's cloud models, and one
	// since removed from Radiance.
	for _, s := range stored {
		if s.Kind == "model" && !strings.Contains(s.Alias, ",") {
			add("model", s.Alias, s.Alias, modelnames.FromCloudID(strings.TrimSuffix(s.Alias, ".safetensors")))
		}
		// The insert keeps a record's own spelling, which came first.
		if s.Kind == "lora" {
			add("lora", s.Alias, s.Alias, modelnames.FromID(strings.TrimSuffix(s.Alias, ".safetensors")))
		}
	}
	if err := s.store.Models.ReplaceLibraryNames(ctx, names); err != nil {
		slog.Error("Studio could not save the Library's names", "error", err)
	}
}
