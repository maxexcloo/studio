package jobrequest

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A character's picture leads with its framing and is made from one picture of them alone.
func TestACharacterPictureIsMadeFromOneOther(t *testing.T) {
	t.Parallel()
	who := characters.Character{ID: 3, Appearance: "a tall sailor in boots", Face: 1, Body: 2}
	takes := capability.Set{Kind: "image", Edit: true, References: 4, DefaultSize: "1024x1024"}
	for name, test := range map[string]struct {
		who    characters.Character
		role   string
		source int64
		caps   capability.Set
		want   []int64
	}{
		"a scene from the face":          {who, "scene", 0, takes, []int64{1}},
		"a body from the face":           {who, "body", 0, takes, []int64{1}},
		"a face from where they started": {who, "face", 9, takes, []int64{9}},
		"a face again from the body":     {who, "face", 0, takes, []int64{2}},
		"a face again from itself":       {characters.Character{Appearance: "a sailor", Face: 1}, "face", 0, takes, []int64{1}},
		"a first face":                   {characters.Character{Appearance: "a sailor"}, "face", 0, takes, nil},
		"a model that takes none":        {who, "scene", 0, capability.Set{Kind: "image", DefaultSize: "1024x1024"}, nil},
	} {
		job, ok := CharacterPicture(test.who, test.role, test.source, provenance.ProviderRadiance, "m", test.caps)
		if !ok {
			t.Fatalf("%s: no job", name)
		}
		var from []int64
		for _, r := range job.References {
			from = append(from, r.ID)
		}
		var sent struct{ Prompt string }
		if err := json.Unmarshal(job.Request, &sent); err != nil {
			t.Fatal(err)
		}
		prompt := sent.Prompt
		card, _ := prompts.CardOf(test.role)
		if !slices.Equal(from, test.want) || !strings.HasPrefix(prompt, card.Prompt) || !strings.HasSuffix(prompt, "\n\n"+test.who.Appearance) ||
			strings.Contains(prompt, prompts.Cards.Keep) != (test.want != nil) {
			t.Errorf("%s: made from %v, want %v, as %q", name, from, test.want, prompt)
		}
		if test.who.Prompt(prompt) != prompt {
			t.Errorf("%s: the character's appearance would join the prompt twice", name)
		}
	}
}
