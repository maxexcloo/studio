package generation

import (
	"database/sql"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A tool may name a LoRA as people see it: the one of the model's called that is taken, and a name several share is
// refused with each. One the account isn't offered is never found by its name.
func TestALoRAIsKnownByTheNamePeopleSee(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, a := serving(t, `{"data":[]}`)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	entries := []records.Entry{{ID: radiancefake.Adapter, Name: "Harbour UltraReal"}, {ID: "twin-a", Name: "Twin"}, {ID: "twin-b", Name: "Twin"}, {ID: "kept-back", Name: "Kept Back Here", Uncensored: true},
		{ID: "unread", Name: "Unread Yet"}, {ID: "elsewhere", Name: "Elsewhere Look"}}
	for i := range entries {
		entries[i].Kind, entries[i].Data = "loras", []byte(`{"strength":0.6}`)
		if id := entries[i].ID; id != radiancefake.Adapter && id != "elsewhere" {
			if _, err := s.Radiance.SetAdapter(ctx, id, "/fixture/"+id+".safetensors", true); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := records.Import(ctx, s.Store, entries); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE library_items SET reviewed_at=1 WHERE id<>'unread'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct{ want, says string }{
		"Harbour UltraReal":  {want: radiancefake.Adapter},
		" harbour ultrareal": {want: radiancefake.Adapter},
		radiancefake.Adapter: {want: radiancefake.Adapter},
		"twin-b":             {want: "twin-b"},
		"Twin":               {says: "has 2 LoRAs called Twin; name one of twin-a, twin-b"},
		"Harbour":            {says: "has no LoRA named Harbour"},
		"Kept Back Here":     {says: "has no LoRA named Kept Back Here"},
		"Unread Yet":         {says: "has no LoRA named Unread Yet"},
		"Elsewhere Look":     {says: "has no LoRA named Elsewhere Look"},
	} {
		asked := []AskedLoRA{{Name: name}}
		named, err := s.NamedLoRAs(ctx, a, radiancefake.ImageModel, asked)
		made, failed := (&call{Service: s, a: a, req: Request{Kind: "image", LoRAs: asked}, cards: map[string]capability.Set{}}).settingsFor(ctx, radiancefake.ImageModel)
		if c.says != "" {
			if err == nil || !strings.Contains(err.Error(), c.says) || failed == nil || failed.Error() != err.Error() {
				t.Errorf("%q was refused with %v, and by generate with %v; want %q", name, err, failed, c.says)
			}
			continue
		}
		want := []provenance.LoRA{{Name: c.want, Strength: 0.6}}
		if err != nil || !reflect.DeepEqual(*named, want) || failed != nil || !reflect.DeepEqual(made.LoRAs, want) {
			t.Errorf("%q came to %+v, %v, and in generate to %+v, %v", name, named, err, made.LoRAs, failed)
		}
		if asked[0].Name != name {
			t.Errorf("%q was changed in the call itself", name)
		}
	}
	// With no model named, one that has the LoRA by either name is chosen.
	for _, name := range []string{"Harbour UltraReal", radiancefake.Adapter} {
		if got, err := s.loraModel(ctx, a, "image", "", radiancefake.ColdModel, []string{name}); err != nil || got == radiancefake.ColdModel {
			t.Errorf("%q runs on %s, %v", name, got, err)
		}
	}
}
