package chat

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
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
	told, err := s.generationModels(t.Context(), a.ID, false)
	if want := "Images run on Quiet Moss v1.0 (model ID " + radiancefake.ImageModel + ")"; err != nil || !strings.Contains(told, want) {
		t.Fatalf("instructions %q %v, want %q", told, err, want)
	}
}
