package generation

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// models says where each model runs, its family and its uses, gives guides only when asked, and
// leaves out what generate refuses for the account's Taste.
func TestModelsAreCompactAndSayWhatToChooseBy(t *testing.T) {
	ctx := t.Context()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := library.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	const guide = "Lead with the subject and name the light."
	if err := records.Import(ctx, db, []records.Entry{
		{Kind: "guides", ID: "sdxl", Name: "SDXL", Data: []byte(`{"instruction":"` + guide + `"}`)},
		{Kind: "guides", ID: radiancefake.InpaintModel, Name: "Inpaint", Data: []byte(`{"instruction":"` + guide + `"}`)},
	}); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	a.Access.Features = map[string]bool{"cloudModels": true, "uncensoredModels": true}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,'image','a',1,1,0,'image/png','',?,7)`, a.ID, radiancefake.ImageModel)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	const cloud = "grok-imagine-image"
	tastes := &domainstest.Taste{Knows: taste.Facts{Families: map[string]string{radiancefake.ImageModel: "sdxl"}}}
	s := Service{Services: plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, ""), Enabled: func(string) bool { return true },
		Cloud: &plugin.Cloud{
			GenerationModels: func(context.Context) ([]string, error) { return []string{cloud}, nil },
			Generation:       func(string) (capability.Set, bool) { return capability.Set{Kind: "image"}, true },
		},
		Core: domains.New(domains.Offers{Taste: tastes})}}
	list := func(kind string, guides bool) (map[string]ModelEntry, string) {
		t.Helper()
		out, err := s.ListModels(ctx, a, kind, guides)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(out)
		listed := map[string]ModelEntry{}
		for _, m := range out {
			listed[m.ID] = m
		}
		return listed, string(raw)
	}

	models, raw := list("image", false)
	if strings.Contains(raw, guide) || strings.Contains(raw, `"guides"`) {
		t.Errorf("models gave guides unasked: %s", raw)
	}
	if m := models[radiancefake.ImageModel]; m.Source != "local" || m.Family != "sdxl" || m.Used != 1 || m.LastUsedAt != 7 {
		t.Errorf("the local model reads %+v", m)
	}
	if m := models[cloud]; m.Source != "cloud" || m.Family != "grok-imagine" || m.Used != 0 {
		t.Errorf("the cloud model reads %+v", m)
	}
	if !strings.Contains(raw, `"used":0`) || strings.Contains(raw, `"lastUsedAt":0`) {
		t.Errorf("an unused model doesn't say so: %s", raw)
	}
	// A guide two models follow is written out once.
	if _, raw := list("image", true); strings.Count(raw, guide) != 1 || !strings.Contains(raw, "Same as ") {
		t.Errorf("models asked for guides gave %s", raw)
	}

	for name, c := range map[string]struct {
		never taste.Ref
		gone  []string
	}{
		"model":    {taste.Ref{Kind: "models", ID: radiancefake.ImageModel}, []string{radiancefake.ImageModel}},
		"family":   {taste.Ref{Kind: "families", ID: "SDXL"}, []string{radiancefake.ImageModel}},
		"cloud":    {taste.Ref{Kind: "traits", ID: "cloud"}, []string{cloud}},
		"no LoRAs": {taste.Ref{Kind: "traits", ID: "no-loras"}, nil},
	} {
		tastes.Steers.Never.Refs = []taste.Ref{c.never}
		left, _ := list("image", false)
		for id := range models {
			if _, listed := left[id]; listed == slices.Contains(c.gone, id) {
				t.Errorf("never %s: %s listed %v", name, id, listed)
			}
		}
		// What models leaves out is what generate refuses.
		for _, id := range c.gone {
			if s.WantedSettings(ctx, a, id, provenance.Settings{}, capability.Set{}) == nil {
				t.Errorf("never %s: generate takes %s", name, id)
			}
		}
	}
	tastes.Steers.Never.Refs = []taste.Ref{{Kind: "traits", ID: "local"}}
	if chat, _ := list("chat", false); len(chat) == 0 {
		t.Error("a rule on generated results left out the chat models")
	}
}
