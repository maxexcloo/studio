package radiance

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestThinkingLevelsAreThoseAModelTakes(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		id        string
		reasoning bool
		efforts   []string
		want      []string
	}{
		"doesn't think": {"m", false, nil, []string{}},
		"takes any":     {"m", true, nil, []string{"off", "low", "medium", "high"}},
		"takes some":    {"m", true, []string{"none", "minimal", "low", "medium", "xhigh"}, []string{"off", "low", "medium", "xhigh"}},
		"takes most":    {"m", true, []string{"none", "minimal", "low", "high", "max"}, []string{"off", "low", "high", "max"}},
		"cloud":         {"cloud/m", true, nil, settings.Thinkings[1:]},
	} {
		m := Model{ID: c.id, Capabilities: Capabilities{Reasoning: c.reasoning, ReasoningEfforts: c.efforts}}
		if got := m.ThinkingLevels(); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestNearestIsTheHardestLevelBelowElseTheLeastAbove(t *testing.T) {
	t.Parallel()
	levels := []string{"off", "low", "medium", "xhigh"}
	for chosen, want := range map[string]string{"low": "low", "high": "medium", "max": "xhigh", "minimal": "low", "none": "none", "unheard": "unheard"} {
		if got := nearest(levels, chosen); got != want {
			t.Errorf("%s: %s, want %s", chosen, got, want)
		}
	}
	if got := nearest([]string{"off", "high"}, "low"); got != "high" {
		t.Errorf("low, with only high: %s", got)
	}
	if got := nearest(nil, "high"); got != "high" {
		t.Errorf("high, with nothing known: %s", got)
	}
}

// Radiance refuses an effort its model's card doesn't list, so a chat, a writer or a look at a picture asks at the
// nearest it does, with that one's room. Its model list isn't read for a request that asks for none.
func TestARequestAsksAtAnEffortItsModelTakes(t *testing.T) {
	t.Parallel()
	var effort any
	var most float64
	listed := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			listed++
			fmt.Fprint(w, `{"data":[{"id":"m","state":"resident","capabilities":{"chat":true,"reasoning":true,"reasoning_efforts":["none","minimal","low","medium","xhigh"]}}]}`)
			return
		}
		body := map[string]any{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		effort = body["reasoning_effort"]
		most, _ = body["max_completion_tokens"].(float64)
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	client, messages := New(server.URL, ""), []ChatMessage{{Role: "user", Content: "Hi"}}
	for asked, want := range map[string]struct {
		effort any
		most   float64
	}{"high": {"medium", 6300}, "xhigh": {"xhigh", 24300}, "none": {"none", 300}, "": {nil, 300}} {
		listed = 0
		ctx := WithJob(t.Context(), "run-name")
		if asked != "" {
			ctx = WithReasoningEffort(ctx, asked)
		}
		if _, err := client.Chat(ctx, "m", messages, nil, nil); err != nil {
			t.Fatal(err)
		}
		if effort != want.effort || most != want.most {
			t.Errorf("%q: asked at %v for %v tokens, want %v and %v", asked, effort, most, want.effort, want.most)
		}
		if read := listed > 0; read != (asked == "high" || asked == "xhigh") {
			t.Errorf("%q: the models were listed %d times", asked, listed)
		}
	}
	look := WithPreset(t.Context(), &Preset{ChatPreset: settings.ChatPreset{Model: "m", Thinking: "high"}})
	if _, err := client.VisionReply(look, "m", "Look.", nil); err != nil || effort != "medium" {
		t.Errorf("a look at a picture asked at %v: %v", effort, err)
	}
}
