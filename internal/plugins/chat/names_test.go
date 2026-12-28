package chat

import (
	"database/sql"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// Chat is told the names the Library gives its default model and the LoRAs it suggests, beside what
// tools take.
func TestChatIsToldLibraryNames(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t, `{"loras":[{"name":"`+radiancefake.Adapter+`","strength":0.8,"reason":"It suits."}]}`)
	offerLoRA(t, s)
	a.Access.Features["loras"] = true
	draft, err := s.suggestLoRAs(t.Context(), a, assistantInput{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: "a lantern"})
	if err != nil || len(draft.LoRAs) != 1 || draft.LoRAs[0].Name != radiancefake.Adapter || draft.LoRAs[0].Title != "Soft Glow" {
		t.Fatalf("suggested %+v %v", draft.LoRAs, err)
	}
	if err := s.Store.ReplaceLibraryNames(t.Context(), []store.LibraryName{
		{Kind: "model", Alias: radiancefake.ImageModel, ID: radiancefake.ImageModel, Name: "Quiet Moss v1.0"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.SaveSetting(t.Context(), a.ID, "work", store.WorkDefaults{ImageModel: radiancefake.ImageModel}, nil); err != nil {
		t.Fatal(err)
	}
	told, err := s.generationModels(t.Context(), a.ID, false)
	if want := "Images run on Quiet Moss v1.0 (model ID " + radiancefake.ImageModel + ")"; err != nil || !strings.Contains(told, want) {
		t.Fatalf("instructions %q %v, want %q", told, err, want)
	}
}

// offerLoRA connects s to a fake Radiance and gives its adapter a reviewed Library record.
func offerLoRA(t *testing.T, s *service) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "key")
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	if err := library.Import(t.Context(), s.Store, []library.Entry{
		{Kind: "loras", ID: radiancefake.Adapter, Name: "Soft Glow", Data: []byte(`{}`)},
	}); err != nil {
		t.Fatal(err)
	}
	// An imported record waits for review, and only reviewed LoRAs are suggested.
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE library_items SET reviewed_at=1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
