package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A plan asks for spare ideas and counts what it leaves out. Each picture keeps the choices its idea
// was suggested with, and one with a spare idea or none takes those left over.
func TestPlanChoosesAmongSpareIdeas(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		reply, ideas, looks   []string
		given, dropped, spare int
	}{
		"a spare in place of a like one": {[]string{"a beagle digs on a beach", "a beagle runs on a beach", "a husky pulls a sled", "", "a corgi naps by a stove"},
			[]string{"a beagle digs on a beach", "a husky pulls a sled", "a corgi naps by a stove"}, []string{"0", "2", "1"}, 5, 1, 1},
		"too few":      {[]string{"", "a husky pulls a sled"}, []string{"a husky pulls a sled", "", ""}, []string{"1", "0", "2"}, 2, 1, 0},
		"far too many": {slices.Repeat([]string{"a husky pulls a sled"}, 20), []string{"a husky pulls a sled", "", ""}, []string{"0", "1", "2"}, 20, 4, 0},
	} {
		s, a, _ := uncensoredChat(t, true, true, nil)
		s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
			out, _ := json.Marshal(map[string][]string{"ideas": test.reply})
			return radiance.ChatMessage{Role: "assistant", Content: string(out)}, nil
		}
		brief := sceneBrief{request: "Dogs", unwanted: func(string) string { return "" }, open: []prompts.Open{{Look: "0"}, {Look: "1"}, {Look: "2"}}}
		plan, err := s.ideas(t.Context(), a, "cloud/talker", brief)
		if err != nil {
			t.Fatal(err)
		}
		var looks []string
		for _, open := range plan.open {
			looks = append(looks, open.Look)
		}
		if !slices.Equal(plan.ideas, test.ideas) || !slices.Equal(looks, test.looks) {
			t.Errorf("%s: planned %q with %s", name, plan.ideas, strings.Join(looks, ", "))
		}
		if plan.given != test.given || plan.dropped != test.dropped || plan.spare != test.spare {
			t.Errorf("%s: %d given, %d dropped, %d spare", name, plan.given, plan.dropped, plan.spare)
		}
	}
	for n, want := range map[int]int{2: 2, 3: 2, 6: 3, 8: 4, 100: mostSpares} {
		if got := spareIdeas(n); got != want {
			t.Errorf("%d pictures have %d spare ideas, want %d", n, got, want)
		}
	}
}

// A chat's standing instructions reach the plan and every prompt's writer at any Variety, and what they
// settle isn't drawn as if it were open.
func TestScenesKeepToStandingInstructions(t *testing.T) {
	t.Parallel()
	const standing = "Women in their twenties, realistic photos, always on a beach. Never cartoons."
	for _, variety := range []string{"low", "", "high"} {
		s, a, _ := uncensoredChat(t, true, true, nil)
		var mu sync.Mutex
		sent := map[string][]string{}
		s.Cloud.Converse = func(ctx context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			mu.Lock()
			defer mu.Unlock()
			job := radiance.Job(ctx)
			sent[job] = append(sent[job], messages[1].Content)
			text := `{"prompt":"A woman wades into the surf and laughs"}`
			if job == "chat-plan" {
				text = `{"ideas":["a woman wades into the surf","a woman reads under a parasol"]}`
				for _, medium := range prompts.Media.Values {
					if strings.Contains(messages[0].Content, medium) {
						t.Errorf("%q: the plan was offered %q", variety, medium)
					}
				}
			}
			return radiance.ChatMessage{Role: "assistant", Content: text}, nil
		}
		c := Conversation{ID: "c", Model: "cloud/talker", Variety: variety, Instructions: standing}
		brief, err := s.sceneBrief(t.Context(), a, c, json.RawMessage(`{"prompt":"Two portraits","models":["`+radiancefake.ImageModel+`"]}`), 2)
		if err != nil {
			t.Fatal(err)
		}
		for _, open := range brief.open {
			if strings.Contains(open.Choices, prompts.Media.Name) || !strings.Contains(open.Choices, "one particular spot in the place asked for") {
				t.Errorf("%q: drew %q", variety, open.Choices)
			}
		}
		if err := s.eachScene(t.Context(), a, c, brief, 2, func(int, string) {}); err != nil {
			t.Fatal(err)
		}
		plans := 1
		if variety == "low" {
			plans = 0
		}
		if len(sent["chat-plan"]) != plans || len(sent["chat-prompts"]) < 2 {
			t.Fatalf("%q: asked %q", variety, sent)
		}
		for job, asked := range sent {
			for _, text := range asked {
				if !strings.Contains(text, "Two portraits\n") || !strings.Contains(text, standing) {
					t.Errorf("%q: %s was asked %q", variety, job, text)
				}
			}
		}
	}
}

// Neither writer is pushed to name a trade or to spread people over every age.
func TestSceneInstructionsAskForNoTrades(t *testing.T) {
	t.Parallel()
	for name, text := range map[string]string{"plan": planInstruction, "scene": sceneInstruction} {
		for _, phrase := range []string{"naming the job", "name the job", "share a job", "every decade", "eighties"} {
			if strings.Contains(text, phrase) {
				t.Errorf("the %s instruction says %q", name, phrase)
			}
		}
		if !strings.Contains(text, "a job or trade unless") || !strings.Contains(text, "standing instructions") {
			t.Errorf("the %s instruction leaves trades or the standing instructions open: %s", name, text)
		}
	}
}

// Subjects named in the plural are a series' own, one to a picture, unless people are asked for together.
func TestSceneInstructionsShowOnePersonOfAPlural(t *testing.T) {
	t.Parallel()
	for name, text := range map[string]string{"plan": planInstruction, "scene": sceneInstruction} {
		for _, phrase := range []string{"named in the plural", "one of them, alone", "unless a couple"} {
			if !strings.Contains(text, phrase) {
				t.Errorf("the %s instruction leaves out %q", name, phrase)
			}
		}
	}
}
