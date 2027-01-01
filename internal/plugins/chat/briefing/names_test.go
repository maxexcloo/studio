package briefing

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/tools"
)

// Chat is told the name the Library gives its default model, beside what tools take.
func TestChatIsToldLibraryNames(t *testing.T) {
	t.Parallel()
	shared, a := chattest.New(t, nil, func(string, any) {})
	s := New(shared)
	offerLoRA(t, s)
	if err := s.Store.Models.ReplaceLibraryNames(t.Context(), []models.LibraryName{
		{Kind: "model", Alias: radiancefake.ImageModel, ID: radiancefake.ImageModel, Name: "Quiet Moss v1.0"},
	}); err != nil {
		t.Fatal(err)
	}
	s.Store.Models.SetRoles(models.Roles{ImageFast: radiancefake.ImageModel})
	told, _, err := s.GenerationModels(t.Context(), a.ID, false)
	if want := "Images run on Quiet Moss v1.0 (model ID " + radiancefake.ImageModel + ")"; err != nil || !strings.Contains(told, want) {
		t.Fatalf("instructions %q %v, want %q", told, err, want)
	}
}

// With no default chosen, Chat is still told the model its pictures and clips start on, with its
// prompting guide, and which guides it was given.
func TestChatIsToldWhatItStartsOnWithNoDefault(t *testing.T) {
	t.Parallel()
	shared, a := chattest.New(t, nil, func(string, any) {})
	s := New(shared)
	offerLoRA(t, s)
	s.Queue = queue.New(t.Context(), s.Store, nil, events.New(), nil)
	if err := records.Import(t.Context(), s.Store, []records.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Pictures", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.ColdModel, Name: "Drafts", Data: []byte(`{"instruction":"Write drafts."}`)},
		{Kind: "guides", ID: "ltx2", Name: "Clips", Data: []byte(`{"instruction":"Write beats."}`)},
		{Kind: "guides", ID: radiancefake.VideoModel, Name: "Clips", Data: []byte(`{"instruction":"Write beats."}`)},
	}); err != nil {
		t.Fatal(err)
	}
	account, err := s.Store.Accounts.EnabledAccount(t.Context(), a.ID)
	if err != nil {
		t.Fatal(err)
	}
	image, err := tools.GenerateModel(t.Context(), s.Services, account, []byte(`{"prompt":"a gum tree"}`))
	if err != nil {
		t.Fatal(err)
	}
	told, given, err := s.GenerationModels(t.Context(), a.ID, false)
	if err != nil || !strings.Contains(told, "(model ID "+image+")") || !strings.Contains(told, "Prompting guide for "+image) ||
		!strings.Contains(told, "Videos run on") || strings.Contains(told, "Write beats.") || len(given) != 1 {
		t.Fatalf("told %q, given %q, %v", told, given, err)
	}
	if told, given, err = s.GenerationModels(t.Context(), a.ID, true); err != nil || !strings.Contains(told, "Write beats.") || len(given) != 2 {
		t.Fatalf("a chat about video is told %q, given %q, %v", told, given, err)
	}
}

// Where Radiance stops answering once the model is chosen, Chat is told its guide couldn't be looked up, and still
// given one filed under the model's own ID.
func TestChatIsToldOfAGuideItCannotLookUp(t *testing.T) {
	t.Parallel()
	const unknown = "Its prompting guide can't be looked up now"
	for filed, want := range map[string]string{"sdxl": unknown, radiancefake.ImageModel: "Write tags."} {
		t.Run(filed, func(t *testing.T) {
			t.Parallel()
			shared, a := chattest.New(t, nil, func(string, any) {})
			s := New(shared)
			offerLoRA(t, s)
			fake, lists := radiancefake.New(), atomic.Int32{}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/models" && lists.Add(1) > 1 {
					http.Error(w, "starting", http.StatusServiceUnavailable)
					return
				}
				fake.ServeHTTP(w, r)
			}))
			t.Cleanup(upstream.Close)
			s.Radiance = radiance.New(upstream.URL, "key")
			s.Queue = queue.New(t.Context(), s.Store, nil, events.New(), nil)
			s.Store.Models.SetRoles(models.Roles{ImageFast: radiancefake.ImageModel})
			if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "guides", ID: filed, Name: "Pictures", Data: []byte(`{"instruction":"Write tags."}`)}}); err != nil {
				t.Fatal(err)
			}
			told, given, err := s.GenerationModels(t.Context(), a.ID, false)
			if err != nil || !strings.Contains(told, "Images run on") || !strings.Contains(told, want) || strings.Contains(told, unknown) != (want == unknown) || len(given) != map[bool]int{false: 1}[want == unknown] {
				t.Errorf("told %q, given %q: %v", told, given, err)
			}
		})
	}
}

// A default the person's Taste never uses would have generate refuse Chat's first call, so Chat is told of, and a call
// that names no model runs on, one it allows, of a class where the call asks for one.
func TestChatStartsOnAModelTasteAllows(t *testing.T) {
	t.Parallel()
	shared, a := chattest.New(t, nil, func(string, any) {})
	s := New(shared)
	offerLoRA(t, s)
	s.Queue = queue.New(t.Context(), s.Store, nil, events.New(), nil)
	s.Store.Models.SetRoles(models.Roles{ImageFast: radiancefake.ImageModel})
	account, err := s.Store.Accounts.EnabledAccount(t.Context(), a.ID)
	if err != nil {
		t.Fatal(err)
	}
	starts := func(never ...taste.Ref) (model string) {
		t.Helper()
		s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: never}}}})
		model, err := tools.GenerateModel(t.Context(), s.Services, account, []byte(`{"prompt":"a gum tree"}`))
		if err != nil {
			t.Fatal(err)
		}
		if told, _, err := s.GenerationModels(t.Context(), a.ID, false); err != nil || !strings.Contains(told, "(model ID "+model+")") {
			t.Fatalf("a call runs on %s, told %q, %v", model, told, err)
		}
		return model
	}
	if model := starts(); model != radiancefake.ImageModel {
		t.Fatalf("starts on %s, not the default", model)
	}
	never := taste.Ref{Kind: "models", ID: radiancefake.ImageModel, Never: true}
	if model := starts(never); model == "" || model == radiancefake.ImageModel {
		t.Fatalf("with the default marked never, starts on %q", model)
	}
}

// offerLoRA connects s to a fake Radiance and gives its adapter a reviewed Library record.
func offerLoRA(t *testing.T, s *Service) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "key")
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	if err := records.Import(t.Context(), s.Store, []records.Entry{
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
