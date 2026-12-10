package compare

import (
	"database/sql"
	"encoding/json"
	"io/fs"
	"path/filepath"
	"reflect"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// The migration rewrites each variant's request, as Radiance's fields with Studio's own beside
// them, into the job input Studio takes, which Again and Retry then run.
func TestMigrationNamesVariantRequestsAsStudio(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, _ := fs.Sub(migrations, "migrations")
	earlier := fstest.MapFS{}
	names, _ := fs.Glob(files, "*.sql")
	for _, name := range names {
		if name < "012" {
			data, _ := fs.ReadFile(files, name)
			earlier[name] = &fstest.MapFile{Data: data}
		}
	}
	if err := db.MigratePlugin(ctx, "compare", earlier); err != nil {
		t.Fatal(err)
	}
	owner, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (1,?,'Gums','a gum tree',0);
			INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request) VALUES
			(1,0,'A','image','radiance','fixture','{"prompt":"a gum tree","negative_prompt":"blur","n":2,"size":"1024x768","seed":7,
				"num_inference_steps":8,"guidance_scale":3.5,"sampler":"euler","loras":["ink:0.8","glow"],"loraTriggers":{"ink":["ohwx"]},
				"referenceIds":[3,{"id":4,"role":"reference"}],"upscaleAfter":true,"enhance":"off"}'),
			(1,1,'B','video','radiance','clip','{"prompt":"a gum tree at dusk","seconds":"5","seed":-1,"loras":[{"name":"film-grain","strength":0.5}],
				"referenceIds":[3,4],"referenceRoles":["","end"]}'),
			(1,2,'C','video','cloud','grok-imagine-video','{"prompt":"a gum tree","duration":6,"aspect_ratio":"16:9","quality":"high"}')`, owner.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "compare", files); err != nil {
		t.Fatal(err)
	}
	s := &service{plugin.Services{Store: db}}
	input, err := s.template(ctx, owner.ID, 1)
	if err != nil {
		t.Fatal(err)
	}
	var want []store.JobInput
	err = json.Unmarshal([]byte(`[
		{"negative":"blur","count":2,"size":"1024x768","seed":7,"steps":8,"guidance":3.5,"sampler":"euler",
			"loras":[{"name":"ink","strength":0.8,"triggers":["ohwx"]},{"name":"glow","strength":1}],
			"references":[{"id":3,"role":"reference"},{"id":4,"role":"reference"}],"upscaleAfter":true,"enhance":"off"},
		{"prompt":"a gum tree at dusk","seconds":5,"loras":[{"name":"film-grain","strength":0.5}],
			"references":[{"id":3,"role":"start"},{"id":4,"role":"end"}]},
		{"seconds":6,"aspect":"16:9","quality":"high"}]`), &want)
	if err != nil {
		t.Fatal(err)
	}
	if len(input.Variants) != len(want) {
		t.Fatalf("variants: %+v", input.Variants)
	}
	for i, variant := range input.Variants {
		if !reflect.DeepEqual(variant.Settings, want[i]) {
			got, _ := json.Marshal(variant.Settings)
			t.Errorf("variant %d: %s", i, got)
		}
	}
}
