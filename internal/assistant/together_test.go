package assistant

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Prompts a rewrite pads with the same words are named, and those alike as given are left alone.
func TestDrawnTogetherNamesPromptsMadeAlike(t *testing.T) {
	t.Parallel()
	before := []string{
		"A baker lifts sourdough from a brick oven before dawn",
		"Two surfers run into grey winter waves with yellow boards",
		"An old violin maker sands a spruce plate beside a stove",
	}
	const padding = ", candid documentary photograph, soft window light, visible pores, natural asymmetry, shallow focus, muted palette, quiet mood"
	if got := drawnTogether(before, []string{before[0] + padding, before[1] + padding, before[2]}, ""); !slices.Equal(got, []string{"1", "2"}) {
		t.Errorf("padded alike: %q", got)
	}
	same := []string{before[0], before[0] + " in snow", before[2]}
	if got := drawnTogether(same, same, ""); len(got) != 0 {
		t.Errorf("alike as given: %q", got)
	}
	// What the person asks of who is shown is in each, and isn't padding.
	if got := drawnTogether(before, []string{before[0] + padding, before[1] + padding, before[2]}, "Candid"+padding); len(got) != 0 {
		t.Errorf("alike as asked: %q", got)
	}
}

// batchWriter is a service whose text model answers each request with the next reply, and what it was asked and
// how long a reply it was allowed.
func batchWriter(t *testing.T, replies ...string) (s *Service, a accounts.Account, asked *[]string, tokens *[]int) {
	t.Helper()
	s, a = partsService(t)
	asked, tokens = &[]string{}, &[]int{}
	s.Cloud.Converse = func(ctx context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		*asked, *tokens = append(*asked, messages[0].Content+"\n"+messages[len(messages)-1].Content), append(*tokens, radiance.MaxTokens(ctx))
		return radiance.ChatMessage{Role: "assistant", Content: replies[min(len(*asked), len(replies))-1]}, nil
	}
	return s, a, asked, tokens
}

// The rewriter of a batch keeps who is shown first, whole and the same, and only the rest apart, and may
// answer at the length the batch takes.
func TestABatchIsRewrittenAroundWhoIsShown(t *testing.T) {
	t.Parallel()
	const count = 40
	prompt := "A tall woman of 60 with grey curls mends a net"
	list := slices.Repeat([]string{prompt}, count)
	replies := make([]map[string]string, count)
	for i := range replies {
		replies[i] = map[string]string{"text": prompt}
	}
	reply, _ := json.Marshal(map[string]any{"prompts": replies})
	s, a, asked, tokens := batchWriter(t, string(reply))
	out, _, err := s.EnhanceTogether(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, TemplateID: "improve:enhance"}, list, "\nShow a tall woman of 60.", nil)
	if err != nil || len(out) != count || len(*asked) != 1 {
		t.Fatalf("rewrote %d in %d asks: %v", len(out), len(*asked), err)
	}
	for _, rule := range []string{"What the person asks of who is shown, such as how they are built and look, comes first in each prompt and in full",
		"describe the same person in one sentence, keep that sentence word for word the same in each", "Leave everything else as unlike as it is", "Show a tall woman of 60."} {
		if !strings.Contains((*asked)[0], rule) {
			t.Errorf("the rewriter isn't told %q", rule)
		}
	}
	if strings.Contains((*asked)[0], "same opening") {
		t.Error("the rewriter is told to open each prompt its own way")
	}
	if (*tokens)[0] < count*350 {
		t.Errorf("%d prompts may take %d tokens", count, (*tokens)[0])
	}
}

// With only Negative Prompt on, one request writes a batch's negatives and leaves its prompts as they were.
func TestABatchsNegativesAreWrittenTogether(t *testing.T) {
	t.Parallel()
	s, a, asked, _ := batchWriter(t, `{"negatives":["blur"]}`, `{"negatives":["blur","text"]}`)
	if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "models", ID: radiancefake.ImageModel, Name: "Fixture", Data: []byte(`{"kind":"image","defaults":{"guidance_scale":4}}`)}}); err != nil {
		t.Fatal(err)
	}
	out, _, err := s.EnhanceTogether(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, AddOns: &[]string{settings.AddOnNegative}}, []string{"A pier", "A lamp"}, "", nil)
	if want := []Enhanced{{"A pier", "blur"}, {"A lamp", "text"}}; err != nil || !slices.Equal(out, want) {
		t.Errorf("wrote %q, want %q: %v", out, want, err)
	}
	// The second ask is for the one the first reply left out.
	if len(*asked) != 2 {
		t.Errorf("asked %d times", len(*asked))
	}
}

// A clip's prompt in a form its model doesn't read is asked for again, as a single one is.
func TestABatchOfClipsTakesItsModelsForm(t *testing.T) {
	t.Parallel()
	const sections = `integrated_multimodal_description: [Shot 1] A gull lands.`
	in := func(prompts ...string) string {
		var list []map[string]string
		for _, p := range prompts {
			list = append(list, map[string]string{"text": p})
		}
		reply, _ := json.Marshal(map[string]any{"prompts": list})
		return string(reply)
	}
	s, a, asked, _ := batchWriter(t, in("A lamp sways.", sections), in("A lamp sways.", "A gull lands."))
	out, _, err := s.EnhanceTogether(t.Context(), a, Input{Model: "cloud/talker", GenerationModel: radiancefake.VideoModel, TemplateID: "improve:tidy"}, []string{"A lamp sways", "A gull lands"}, "", nil)
	if err != nil || len(out) != 2 || out[1].Prompt != "A gull lands." || len(*asked) != 2 || !strings.Contains((*asked)[1], "Prompt 2: Your prompt has section labels") {
		t.Errorf("wrote %q after %q: %v", out, *asked, err)
	}
}
