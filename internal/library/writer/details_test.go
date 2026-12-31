package writer

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
)

// The text model is told what the file and source say, its training tags most frequent first, and
// its suggestion is read: a role Studio has, and a description without its full stop.
func TestSuggestLoraAsksWithWhatTheFileSays(t *testing.T) {
	t.Parallel()
	var asked string
	s := &Service{Assistant: &choosing.Assistant{Model: "cloud/writer",
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked = messages[0].Content
			return `{"name":"Harbour Ink","description":"Ink wash harbours.","role":"style","triggers":["harbour ink","Harbour Ink"],"tags":["ink"," harbour "]}`, nil
		}}}
	header := map[string]string{"ss_tag_frequency": `{"set":{"boats":3,"ink wash":9},"more":{"boats":7}}`}
	got, err := s.Suggest(t.Context(), LoRA{ID: "harbour_ink_v2", Name: "Harbour Ink V2", Base: "SDXL 1.0", Header: header, Roles: []string{"motion", "style"}, Reviewed: []string{"Harbour Fog: Soft fog over water"}}, false)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(asked, "Most frequent training tags: boats, ink wash") || !strings.Contains(asked, "Base model: SDXL 1.0") || !strings.Contains(asked, "Harbour Fog: Soft fog over water") ||
		!strings.Contains(asked, "motion for how a video's subject or camera moves") {
		t.Errorf("the text model should read the file's facts: %s", asked)
	}
	if got.Description != "Ink wash harbours" || got.Role != "style" || !slices.Equal(got.Triggers, []string{"harbour ink", "Harbour Ink"}) || !slices.Equal(got.Tags, []string{"ink", " harbour "}) {
		t.Errorf("suggestion: %+v", got)
	}
}
