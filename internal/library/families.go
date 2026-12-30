package library

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"sync"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// ModelFamilies maps model IDs to their family key and each family key to its display name,
// discovered at runtime from Radiance's cards, Library records/names and radiance.HostedFamilies.
type ModelFamilies struct {
	byModel map[string]string
	labels  map[string]string
}

// families keeps the last map built, which holds while Radiance's list and the Library's names stay
// the ones it was built from. Studio has one of each, so one is enough.
var families struct {
	sync.Mutex
	db    *store.Store
	names int64
	// cards is Radiance's list.
	cards json.RawMessage
	built ModelFamilies
}

// LoadModelFamilies gives the model-to-family map, building it when a model's record, its names or
// Radiance's cards have changed since it last was. Nothing may change what it gives.
func LoadModelFamilies(ctx context.Context, rad *radiance.Client, db *store.Store) ModelFamilies {
	var names int64
	if db != nil {
		names = db.Models.Names()
	}
	var cards json.RawMessage
	if rad != nil {
		cards, _ = rad.Models(ctx)
	}
	if db == nil || len(cards) == 0 {
		f, _ := buildModelFamilies(ctx, cards, db)
		return f
	}
	families.Lock()
	if families.db == db && families.names == names && bytes.Equal(families.cards, cards) {
		defer families.Unlock()
		return families.built
	}
	families.Unlock()
	f, whole := buildModelFamilies(ctx, cards, db)
	if whole {
		families.Lock()
		defer families.Unlock()
		families.db, families.names, families.cards, families.built = db, names, cards, f
	}
	return f
}

// buildModelFamilies builds a runtime model-to-family map from Radiance cards, Library records
// and known model aliases. Without cards it falls back to Library and radiance.HostedFamilies. It also
// says whether it read all it set out to.
func buildModelFamilies(ctx context.Context, cards json.RawMessage, db *store.Store) (ModelFamilies, bool) {
	f := ModelFamilies{byModel: map[string]string{}, labels: map[string]string{}}
	whole := true
	if len(cards) > 0 {
		var catalogue struct{ Data []radiance.Model }
		if json.Unmarshal(cards, &catalogue) == nil {
			brands := radiance.Brands(catalogue.Data)
			for _, card := range catalogue.Data {
				fam := card.Metadata.FamilyName
				if fam == "" {
					continue
				}
				f.byModel[card.ID] = fam
				for _, member := range card.Pool {
					if f.byModel[member] == "" {
						f.byModel[member] = fam
					}
				}
				f.labels[fam] = cmp.Or(brands[fam], radiance.ModelName(fam))
			}
		}
	}
	if db != nil {
		err := db.Read(ctx, func(tx *sql.Tx) error {
			if rows, err := tx.QueryContext(ctx, "SELECT id, data FROM library_items WHERE owner_id=0 AND kind=?", records.ModelKind); err != nil {
				whole = false
			} else {
				defer rows.Close()
				for rows.Next() {
					var id string
					var data []byte
					if rows.Scan(&id, &data) != nil {
						continue
					}
					var held struct {
						Family  string   `json:"family"`
						Aliases []string `json:"aliases"`
					}
					_ = json.Unmarshal(data, &held)
					fam := cmp.Or(f.Family(id), held.Family)
					if fam == "" {
						continue
					}
					if f.byModel[id] == "" {
						f.byModel[id] = fam
					}
					for _, alias := range held.Aliases {
						if alias != "" && f.byModel[alias] == "" {
							f.byModel[alias] = fam
						}
					}
				}
			}
			if rows, err := tx.QueryContext(ctx, "SELECT alias, id FROM library_names WHERE kind='model'"); err != nil {
				whole = false
			} else {
				defer rows.Close()
				for rows.Next() {
					var alias, id string
					if rows.Scan(&alias, &id) != nil {
						continue
					}
					if fam := cmp.Or(f.Family(id), f.Family(alias)); fam != "" {
						if f.byModel[id] == "" {
							f.byModel[id] = fam
						}
						if f.byModel[alias] == "" {
							f.byModel[alias] = fam
						}
					}
				}
			}
			return nil
		})
		whole = whole && err == nil && ctx.Err() == nil
	}
	return f, whole
}

// Family returns the family key for model, or "" when none is known.
func (f ModelFamilies) Family(model string) string {
	if model == "" {
		return ""
	}
	if fam := f.byModel[model]; fam != "" {
		return fam
	}
	return radiance.HostedFamily(model)
}

// Label returns the human-readable display name for a family key.
func (f ModelFamilies) Label(family string) string {
	if family == "" {
		return ""
	}
	if label := f.labels[family]; label != "" {
		return label
	}
	if radiance.HostedFamily(family) == family {
		return radiance.CloudModelName(family)
	}
	return radiance.ModelName(family)
}

// Distinct keeps one key of each label from families: one of chosen where it holds one, else the first.
func (f ModelFamilies) Distinct(families, chosen []string) []string {
	at := map[string]int{}
	var out []string
	for _, fam := range families {
		label := f.Label(fam)
		i, held := at[label]
		if !held {
			at[label] = len(out)
			out = append(out, fam)
		} else if slices.Contains(chosen, fam) && !slices.Contains(chosen, out[i]) {
			out[i] = fam
		}
	}
	return out
}

// Resolve returns the known model IDs and cloud family prefixes matching any of families, or any
// family that reads the same as one.
func (f ModelFamilies) Resolve(families []string) (models, prefixes []string) {
	want := map[string]bool{}
	for _, fam := range families {
		label := f.Label(fam)
		want[label] = true
		for _, hosted := range radiance.HostedFamilies() {
			if label == f.Label(hosted) && !slices.Contains(prefixes, hosted) {
				prefixes = append(prefixes, hosted)
			}
		}
	}
	seen := map[string]bool{}
	for model, fam := range f.byModel {
		if want[f.Label(fam)] && !seen[model] {
			seen[model] = true
			models = append(models, model)
		}
	}
	slices.Sort(models)
	slices.Sort(prefixes)
	return models, prefixes
}

// Apply resolves filter.Families into filter.FamilyModels and filter.FamilyPrefixes for querying.
func (f ModelFamilies) Apply(filter *listing.GalleryFilter) {
	if len(filter.Families) == 0 {
		filter.FamilyModels, filter.FamilyPrefixes = nil, nil
		return
	}
	filter.FamilyModels, filter.FamilyPrefixes = f.Resolve(filter.Families)
}
