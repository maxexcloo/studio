package writer

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// The conversation shows how many of a batch's prompts are written, and clears it once they are.
func TestAChatShowsPromptsBeingWritten(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var shown []string
	shared, a := chattest.New(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{Role: "assistant", Content: `{"prompt":"A heron"}`}, nil
	}, func(_ string, value any) {
		if c, ok := value.(wire.Conversation); ok {
			mu.Lock()
			shown = append(shown, c.Waiting)
			mu.Unlock()
		}
	})
	s := testWriter(shared)
	wrote := s.progress(a, wire.Conversation{ID: "c"}, 3)
	if err := s.eachPrompt(t.Context(), a, "cloud/talker", make([][]radiance.ChatMessage, 3), func(int, string) string { return "" }, func(int, string, string) { wrote() }); err != nil {
		t.Fatal(err)
	}
	s.shows.Wait(a.ID, "c", "")
	if want := []string{"Writing prompts · 0 of 3", "Writing prompts · 1 of 3", "Writing prompts · 2 of 3", "Writing prompts · 3 of 3", ""}; !slices.Equal(shown, want) {
		t.Fatalf("the chat showed %q, want %q", shown, want)
	}
}

// Where fewer ideas than pictures can be used, Studio asks once more, apart from those it has.
func TestScenesAskAgainForMissingIdeas(t *testing.T) {
	t.Parallel()
	const digs, runs, sled = "a beagle digs on a beach", "a terrier runs through surf", "a husky pulls a sled"
	for name, test := range map[string]struct {
		replies [][]string
		want    []string
	}{
		"enough":            {[][]string{{digs, runs, sled}}, []string{digs, runs, sled}},
		"a second reply":    {[][]string{{digs}, {runs, sled}}, []string{digs, runs, sled}},
		"one more call":     {[][]string{{digs}, {runs}, {sled}}, []string{digs, runs, sled}},
		"still one missing": {[][]string{{digs}, {runs}, {}, {}}, []string{digs, runs}},
	} {
		shared, a, _ := chattest.Uncensored(t, true, true, nil)
		s := testWriter(shared)
		asked := 0
		s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
			asked++
			return radiance.ChatMessage{Role: "assistant", Content: ideastest.Ideas(test.replies[asked-1]...)}, nil
		}
		plan, err := s.ideas(t.Context(), a, "cloud/talker", SceneBrief{wanted: ideas.Brief{Request: "Dogs"}}, 3)
		if err != nil || !slices.Equal(plan.Ideas, test.want) || asked != len(test.replies) {
			t.Errorf("%s: planned %q after %d calls: %v", name, plan.Ideas, asked, err)
		}
	}
}

// A chat's standing instructions reach the plan and every prompt's writer at any Variety.
func TestScenesKeepToStandingInstructions(t *testing.T) {
	t.Parallel()
	const standing = "Women in their twenties, realistic photos, always on a beach. Never cartoons."
	for _, variety := range []string{"low", "", "high"} {
		shared, a, _ := chattest.Uncensored(t, true, true, nil)
		s := testWriter(shared)
		var mu sync.Mutex
		sent := map[string][]string{}
		s.Cloud.Converse = func(ctx context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
			mu.Lock()
			defer mu.Unlock()
			job := radiance.Job(ctx)
			sent[job] = append(sent[job], messages[1].Content)
			text := `{"prompt":"A woman wades into the surf and laughs"}`
			if job == "ideas" {
				text = ideastest.Ideas("a woman wades into the surf", "a woman reads under a parasol")
			}
			return radiance.ChatMessage{Role: "assistant", Content: text}, nil
		}
		c := wire.Conversation{ID: "c", Model: "cloud/talker", Variety: variety, Instructions: standing}
		brief, err := s.SceneBrief(t.Context(), a, c, json.RawMessage(`{"prompt":"Two portraits","models":["`+radiancefake.ImageModel+`"]}`), 2)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.EachScene(t.Context(), a, c, brief, 2, func(int, string) {}); err != nil {
			t.Fatal(err)
		}
		plans := 1
		if variety == "low" {
			plans = 0
		}
		if len(sent["ideas"]) != plans || len(sent["chat-prompts"]) < 2 {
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
	for name, text := range map[string]string{"ideas": seriesGoal, "scene": sceneInstruction} {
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
	for name, text := range map[string]string{"ideas": seriesGoal, "scene": sceneInstruction} {
		for _, phrase := range []string{"named in the plural", "one of them, alone", "in the plural or by several looks"} {
			if !strings.Contains(text, phrase) {
				t.Errorf("the %s instruction leaves out %q", name, phrase)
			}
		}
	}
}

// A batch's plan is a call of its own job, tried again apart from the prompts written from it, and
// both keep why their model was chosen.
func TestScenesKeepWhyTheirModelWasChosen(t *testing.T) {
	t.Parallel()
	shared, a, _ := chattest.Uncensored(t, true, true, nil)
	s := testWriter(shared)
	var planned atomic.Int32
	s.Cloud.Converse = func(ctx context.Context, model string, _ []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		ctx, done := radiance.Asking(ctx, model)
		defer done()
		radiance.Record(ctx, s.Store.Statistics, statistics.ModelSample{Model: model, Provider: provenance.ProviderCloud, Kind: radiance.Job(ctx), Succeeded: true})
		text := `{"prompt":"a baker at dawn"}`
		if radiance.Job(ctx) == "ideas" {
			if text = `{"ideas":["a baker at dawn","a baker at dusk"]}`; planned.Add(1) == 1 {
				text = "no answer"
			}
		}
		return radiance.ChatMessage{Role: "assistant", Content: text}, nil
	}
	brief := SceneBrief{request: "people at work", unwanted: func(string) string { return "" }, wanted: ideas.Brief{Request: "people at work"}}
	if err := s.EachScene(t.Context(), a, wire.Conversation{ID: "c", Model: "cloud/talker"}, brief, 2, func(int, string) {}); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	s.Store.Statistics.KeepSamples(ctx)
	got, err := s.Store.Statistics.Performance(t.Context(), 30)
	if err != nil || len(got) != 2 {
		t.Fatalf("want the plan and the prompts, got %+v: %v", got, err)
	}
	for i, want := range []struct {
		kind    string
		retried float64
	}{{"chat-prompts", 0}, {"ideas", 1}} {
		if p := got[i]; p.Kind != want.kind || p.Model != "cloud/talker" || p.Samples != 2 || p.RetryRate != want.retried ||
			!slices.Equal(p.Reasons, []statistics.ModelReason{statistics.ReasonNamed}) {
			t.Errorf("want %+v, got %+v", want, p)
		}
	}
}
