package library

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
)

// The text model is told what the file and source say, its training tags most frequent first, and
// its suggestion is tidied: a role Studio has, trigger words and tags without repeats.
func TestSuggestLoraAsksWithWhatTheFileSays(t *testing.T) {
	t.Parallel()
	var asked string
	l := library{Service: core.New(plugin.Services{Assistant: &radiance.Assistant{Model: "cloud/writer",
		CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			asked = messages[0].Content
			return `{"name":"Harbour Ink","description":"Ink wash harbours.","role":"style","triggers":["harbour ink","Harbour Ink"],"tags":["ink"," harbour "]}`, nil
		}}})}
	header := map[string]string{"ss_tag_frequency": `{"set":{"boats":3,"ink wash":9},"more":{"boats":7}}`}
	got, err := l.suggestLora(t.Context(), records.Entry{ID: "harbour_ink_v2", Name: "Harbour Ink V2"}, map[string]any{"base": "SDXL 1.0"}, &records.Source{}, header, []string{"Harbour Fog: Soft fog over water"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(asked, "Most frequent training tags: boats, ink wash") || !strings.Contains(asked, "Base model: SDXL 1.0") || !strings.Contains(asked, "Harbour Fog: Soft fog over water") ||
		!strings.Contains(asked, "motion for how a video's subject or camera moves") {
		t.Errorf("the text model should read the file's facts: %s", asked)
	}
	if got.Description != "Ink wash harbours" || got.Role != "style" || !slices.Equal(got.Triggers, []string{"harbour ink"}) || !slices.Equal(got.Tags, []string{"ink", "harbour"}) {
		t.Errorf("suggestion: %+v", got)
	}
}
