package chat

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// Chat is told the name the Library gives its default model, beside what tools take.
func TestChatIsToldLibraryNames(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	offerLoRA(t, s)
	if err := s.Store.ReplaceLibraryNames(t.Context(), []store.LibraryName{
		{Kind: "model", Alias: radiancefake.ImageModel, ID: radiancefake.ImageModel, Name: "Quiet Moss v1.0"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.SaveSetting(t.Context(), a.ID, "work", store.WorkDefaults{ImageModel: radiancefake.ImageModel}, nil); err != nil {
		t.Fatal(err)
	}
	told, _, err := s.generationModels(t.Context(), a.ID, false)
	if want := "Images run on Quiet Moss v1.0 (model ID " + radiancefake.ImageModel + ")"; err != nil || !strings.Contains(told, want) {
		t.Fatalf("instructions %q %v, want %q", told, err, want)
	}
}

// With no default chosen, Chat is still told the model its pictures and clips start on, with its
// prompting guide, and which guides it was given.
func TestChatIsToldWhatItStartsOnWithNoDefault(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	offerLoRA(t, s)
	s.Queue = queue.New(t.Context(), s.Store, nil, events.New(), nil)
	if err := library.Import(t.Context(), s.Store, []library.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Pictures", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.ColdModel, Name: "Drafts", Data: []byte(`{"instruction":"Write drafts."}`)},
		{Kind: "guides", ID: "ltx2", Name: "Clips", Data: []byte(`{"instruction":"Write beats."}`)},
		{Kind: "guides", ID: radiancefake.VideoModel, Name: "Clips", Data: []byte(`{"instruction":"Write beats."}`)},
	}); err != nil {
		t.Fatal(err)
	}
	account, err := s.Store.EnabledAccount(t.Context(), a.ID)
	if err != nil {
		t.Fatal(err)
	}
	image, err := tools.GenerateModel(t.Context(), s.Services, account, []byte(`{"prompt":"a gum tree"}`))
	if err != nil {
		t.Fatal(err)
	}
	told, given, err := s.generationModels(t.Context(), a.ID, false)
	if err != nil || !strings.Contains(told, "(model ID "+image+")") || !strings.Contains(told, "Prompting guide for "+image) ||
		!strings.Contains(told, "Videos run on") || strings.Contains(told, "Write beats.") || len(given) != 1 {
		t.Fatalf("told %q, given %q, %v", told, given, err)
	}
	if told, given, err = s.generationModels(t.Context(), a.ID, true); err != nil || !strings.Contains(told, "Write beats.") || len(given) != 2 {
		t.Fatalf("a chat about video is told %q, given %q, %v", told, given, err)
	}
}
