package taste

import (
	"context"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestTastePromptsEnforcesCloudChatModelPolicy(t *testing.T) {
	t.Parallel()
	s, account := tasteStore(t)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "")
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO restricted_models(model) VALUES ('cloud/text-restricted')")
		return err
	})
	chat := radiance.Model{ID: "cloud/text"}
	chat.Capabilities.Chat = true
	uncensored := radiance.Model{ID: "cloud/text-uncensored"}
	uncensored.Capabilities.Chat = true
	restricted := radiance.Model{ID: "cloud/text-restricted"}
	restricted.Capabilities.Chat = true
	s.Cloud = &plugin.Cloud{
		Models: func(context.Context) ([]radiance.Model, error) {
			return []radiance.Model{chat, uncensored, restricted}, nil
		},
		Chat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
			return `{"ideas":[{"label":"Gum Tree","brief":"Warm afternoon","prompt":"A gum tree in warm afternoon light"}]}`, nil
		},
	}
	post := func(model string, features map[string]bool) int {
		r := httptest.NewRequest(http.MethodPost, "/prompts", strings.NewReader(`{"model":"`+model+`"}`))
		w := httptest.NewRecorder()
		a := account
		a.Access = store.Access{Features: features}
		s.prompts(w, r, a)
		return w.Code
	}
	base := map[string]bool{"promptAssistant": true, "cloudModels": true}
	if code := post("cloud/text-uncensored", base); code != 400 {
		t.Fatalf("uncensored cloud model without access returned %d, want 400", code)
	}
	if code := post("cloud/text-restricted", base); code != 400 {
		t.Fatalf("restricted cloud model without access returned %d, want 400", code)
	}
	if code := post("cloud/not-offered", base); code != 400 {
		t.Fatalf("unlisted cloud model returned %d, want 400", code)
	}
	withUncensored := map[string]bool{"promptAssistant": true, "cloudModels": true, "uncensoredModels": true}
	if code := post("cloud/text-restricted", withUncensored); code != 200 {
		t.Fatalf("restricted cloud model with access returned %d, want 200", code)
	}
}

func TestIdeasInstructionNamesTheDraftsKindAndReferences(t *testing.T) {
	t.Parallel()
	video := ideasInstruction("video", 2, []string{"Harbour at Dawn"})
	for _, want := range []string{"makes a video", "2 reference image(s)", "Harbour at Dawn"} {
		if !strings.Contains(video, want) {
			t.Fatalf("video instruction lacks %q:\n%s", want, video)
		}
	}
	image := ideasInstruction("image", 0, nil)
	if !strings.Contains(image, "makes a still image") || strings.Contains(image, "reference image") || strings.Contains(image, "Already offered") {
		t.Fatalf("image instruction = %s", image)
	}
}
