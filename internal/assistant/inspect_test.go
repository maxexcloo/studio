package assistant

import (
	"context"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Inspect Image reads with the assistant's own vision routing: a cloud assistant model that can't
// read images hands the image to the first cloud model that can, and a failed read says so plainly.
func TestInspectUsesTheAssistantsVisionModel(t *testing.T) {
	t.Parallel()
	listed := []radiance.Model{{ID: "cloud/blind"}, {ID: "cloud/sighted"}}
	listed[1].Capabilities.ImageInput = true
	asked, reply, failure := "", `{"issue":"An extra finger on the left hand"}`, error(nil)
	s := New(plugin.Services{Assistant: &choosing.Assistant{
		Model:       "cloud/blind",
		CloudModels: func(context.Context) ([]radiance.Model, error) { return listed, nil },
		CloudChat: func(_ context.Context, model string, messages []radiance.ChatMessage) (string, error) {
			if len(messages[0].Images) != 1 {
				t.Fatalf("asked without the image: %+v", messages)
			}
			asked = model
			return reply, failure
		},
	}})
	if !s.Assistant.ReadsImages(t.Context(), nil) {
		t.Fatal("Inspect Image is hidden though a cloud model reads images")
	}
	got := s.inspectImage(t.Context(), accounts.Account{}, "a hand", "data:image/webp;base64,AA==")
	if asked != "cloud/sighted" || got.Status != "issue" || got.Issue != "An extra finger on the left hand" {
		t.Fatalf("inspected with %q: %+v", asked, got)
	}
	card, _ := prompts.CardOf("body")
	for answer, want := range map[string]Inspection{
		`{"count":1,"whole":true,"fault":""}`:             {Status: "clear", Reason: "No clear problem found"},
		`{"count":1,"whole":false,"fault":"A third leg"}`: {Status: "issue", Issue: "A third leg"},
		`{"issue":""}`: {Status: "unavailable", Reason: "Studio could not inspect this image right now"},
	} {
		reply = answer
		if got := s.inspectCharacter(t.Context(), accounts.Account{}, card, "a sailor", "data:image/webp;base64,AA=="); got != want {
			t.Errorf("%s of a character's picture gave %+v, want %+v", answer, got, want)
		}
	}
	failure = errors.New("upstream said 400: invalid image_url")
	got = s.inspectImage(t.Context(), accounts.Account{}, "a hand", "data:image/webp;base64,AA==")
	if got.Status != "unavailable" || got.Reason != "Studio could not inspect this image right now" {
		t.Fatalf("a failed read showed %+v", got)
	}
	if (&choosing.Assistant{}).ReadsImages(t.Context(), nil) {
		t.Fatal("Inspect Image is offered though no model reads images")
	}
}
