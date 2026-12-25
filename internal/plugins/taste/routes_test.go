package taste

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestTastePromptsEnforcesCloudChatModelPolicy(t *testing.T) {
	t.Parallel()
	chat := radiance.Model{ID: "cloud/text"}
	chat.Capabilities.Chat = true
	uncensored := radiance.Model{ID: "cloud/text-uncensored"}
	uncensored.Capabilities.Chat = true
	s := &service{Services: plugin.Services{Cloud: &plugin.Cloud{
		Models: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{chat, uncensored}, nil },
		Chat:   func(context.Context, string, []radiance.ChatMessage) (string, error) { return `{}`, nil },
	}}}
	post := func(model string, features map[string]bool) int {
		r := httptest.NewRequest(http.MethodPost, "/prompts", strings.NewReader(`{"model":"`+model+`"}`))
		w := httptest.NewRecorder()
		s.prompts(w, r, store.Account{Access: store.Access{Features: features}})
		return w.Code
	}
	base := map[string]bool{"promptAssistant": true, "cloudModels": true}
	if code := post("cloud/text-uncensored", base); code != 400 {
		t.Fatalf("uncensored cloud model without access returned %d, want 400", code)
	}
	if code := post("cloud/not-offered", base); code != 400 {
		t.Fatalf("unlisted cloud model returned %d, want 400", code)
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
