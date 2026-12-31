package guides

import (
	"database/sql"
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Each model reads the guide of its own family, whichever way Studio learns the family, and none
// reads another's.
func TestEachModelReadsItsOwnFamilysGuide(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), librarytest.Store(t)
	families := []string{"flux", "flux2", "krea2", "qwen_image", "chroma", "z_image", "sdxl", "illustrious", "pony",
		"minimax_h3", "minimax_h3_image", "wan", "ltx2", "grok-imagine", "gpt-image", "sora"}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, family := range families {
			data, _ := json.Marshal(Guide{Instruction: "Guide of " + family})
			if _, err := records.Save(ctx, tx, records.Entry{Kind: "guides", ID: family, Name: family, Data: data}, 0); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var models []radiance.Model
	for _, family := range families[:13] {
		m := radiance.Model{ID: family + "-model-8step"}
		m.Metadata.FamilyName = family
		models = append(models, m)
	}
	fast := radiance.Model{ID: "fasth3-iq8r"}
	fast.Metadata.FamilyName = "minimax_h3"
	pool := radiance.Model{ID: "klein-pool", Virtual: true, Pool: []string{"klein-a"}}
	pool.Metadata.FamilyName = "flux2"
	models = append(models, fast, pool, radiance.Model{ID: "klein-a"}, radiance.Model{ID: "wan-pool", Virtual: true, Pool: []string{"wan-model-8step"}},
		radiance.Model{ID: "sora-local"})
	want := map[string]string{"fasth3-iq8r": "minimax_h3", "klein-pool": "flux2", "klein-a": "flux2", "wan-pool": "wan",
		"grok-imagine-image-2.0": "grok-imagine", "grok-imagine-video-1.5": "grok-imagine",
		"gpt-image-1": "gpt-image", "cloud/openai/gpt-image-1": "gpt-image", "sora-2": "sora",
		// A model Radiance lists without a family never borrows one from its name.
		"sora-local": "", "unheard-of": ""}
	for _, family := range families[:13] {
		want[family+"-model-8step"] = family
	}
	for model, family := range want {
		got, err := Texts(ctx, db, accounts.Account{}, radiance.Kin(models, model))
		if err != nil || family == "" && len(got) != 0 || family != "" && !slices.Equal(got, []string{"Guide of " + family}) {
			t.Errorf("%s reads %q, %v; want %q", model, got, err, family)
		}
	}
	off := Following(ctx, false)
	texts, err := Texts(off, db, accounts.Account{}, []string{"wan"})
	name, nameErr := Name(off, db, accounts.Account{}, []string{"wan"})
	if err != nil || nameErr != nil || len(texts) != 0 || name != "" {
		t.Errorf("work that follows no guide reads %q as %q: %v, %v", texts, name, err, nameErr)
	}
	if texts, _ = Texts(Following(off, true), db, accounts.Account{}, []string{"wan"}); len(texts) != 1 {
		t.Error("work asked to follow guides again reads none")
	}
}
