package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// ModelFamilies maps model IDs to their family key and each family key to its display name,
// discovered at runtime from Radiance's cards, Library records/names and radiance.CloudFamily.
type ModelFamilies struct {
	byModel map[string]string
	labels  map[string]string
}

// LoadModelFamilies builds a runtime model-to-family map from Radiance cards, Library records
// and known model aliases. A nil client or unreachable Radiance falls back to Library and
// radiance.CloudFamily without failing.
func LoadModelFamilies(ctx context.Context, rad *radiance.Client, db *store.Store) ModelFamilies {
	f := ModelFamilies{byModel: map[string]string{}, labels: map[string]string{}}
	if rad != nil {
		if raw, err := rad.Models(ctx); err == nil {
			var catalogue struct{ Data []radiance.Model }
			if json.Unmarshal(raw, &catalogue) == nil {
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
	}
	if db != nil {
		_ = db.Read(ctx, func(tx *sql.Tx) error {
			if rows, err := tx.QueryContext(ctx, "SELECT id, data FROM library_items WHERE owner_id=0 AND kind=?", modelKind); err == nil {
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
			if rows, err := tx.QueryContext(ctx, "SELECT alias, id FROM library_names WHERE kind='model'"); err == nil {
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
	}
	return f
}

// Family returns the family key for model, or "" when none is known.
func (f ModelFamilies) Family(model string) string {
	if model == "" {
		return ""
	}
	if fam := f.byModel[model]; fam != "" {
		return fam
	}
	if model == radiance.CloudFamily || strings.HasPrefix(model, radiance.CloudFamily+"-") {
		return radiance.CloudFamily
	}
	return ""
}

// Label returns the human-readable display name for a family key.
func (f ModelFamilies) Label(family string) string {
	if family == "" {
		return ""
	}
	if label := f.labels[family]; label != "" {
		return label
	}
	if family == radiance.CloudFamily {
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
		if label == f.Label(radiance.CloudFamily) && !slices.Contains(prefixes, radiance.CloudFamily) {
			prefixes = append(prefixes, radiance.CloudFamily)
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
func (f ModelFamilies) Apply(filter *store.GalleryFilter) {
	if len(filter.Families) == 0 {
		filter.FamilyModels, filter.FamilyPrefixes = nil, nil
		return
	}
	filter.FamilyModels, filter.FamilyPrefixes = f.Resolve(filter.Families)
}
