package asking

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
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
		m := radiance.Model{ID: c.id, Capabilities: radiance.Capabilities{Reasoning: c.reasoning, ReasoningEfforts: c.efforts}}
		if got := ThinkingLevels(m); !slices.Equal(got, c.want) {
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

// A level goes to Radiance as it was chosen, though the model's card doesn't list it, as the fleet file may map it to
// one it does. Only where Radiance refuses it is the nearest the card lists asked for, with that one's room: in a
// chat somebody watches, a whole reply and a look at a picture alike. No other refusal is met so.
func TestALevelGoesAsChosenUntilRadianceRefusesIt(t *testing.T) {
	t.Parallel()
	type asked struct {
		effort string
		most   int
	}
	var sent []asked
	mapped, refusal := map[string]bool{}, ""
	card := []string{"none", "minimal", "low", "medium", "xhigh"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			efforts, _ := json.Marshal(card)
			fmt.Fprintf(w, `{"data":[{"id":"m","state":"resident","capabilities":{"chat":true,"reasoning":true,"reasoning_efforts":%s}}]}`, efforts)
			return
		}
		var body struct {
			Effort string `json:"reasoning_effort"`
			Most   int    `json:"max_completion_tokens"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		sent = append(sent, asked{body.Effort, body.Most})
		if body.Effort != "" && !mapped[body.Effort] && !slices.Contains(card, body.Effort) {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, refusal)
			return
		}
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer server.Close()
	const level = `{"error":{"code":"unsupported_value","param":"reasoning_effort","message":"'high' is not a level this model's chat template takes. It takes 'low', 'medium' and 'xhigh'"}}`
	messages := []radiance.ChatMessage{{Role: "user", Content: "Hi"}}
	for name, c := range map[string]struct {
		effort, refusal string
		mapped          bool
		want            []asked
		fails           bool
	}{
		"listed":           {"xhigh", level, false, []asked{{"xhigh", 24300}}, false},
		"mapped, unlisted": {"high", level, true, []asked{{"high", 12300}}, false},
		"refused":          {"high", level, false, []asked{{"high", 12300}, {"medium", 6300}}, false},
		"none":             {"none", level, false, []asked{{"none", 300}}, false},
		"unset":            {"", level, false, []asked{{"", 300}}, false},
		"another fault":    {"high", `{"error":{"code":"context_length_exceeded","message":"too long"}}`, false, []asked{{"high", 12300}}, true},
	} {
		mapped, refusal = map[string]bool{"high": c.mapped}, c.refusal
		ctx := WithJob(t.Context(), "run-name")
		if c.effort != "" {
			ctx = WithReasoningEffort(ctx, c.effort)
		}
		for way, delta := range map[string]func(string){"whole": nil, "watched": func(string) {}} {
			sent = nil
			if _, err := Ask(ctx, radiance.New(server.URL, ""), "m", messages, nil, delta); (err != nil) != c.fails || !slices.Equal(sent, c.want) {
				t.Errorf("%s, %s: asked %v, want %v (%v)", name, way, sent, c.want, err)
			}
		}
	}
	mapped, refusal, sent = nil, level, nil
	look := WithPreset(WithJob(t.Context(), "run-name"), &Preset{ChatPreset: settings.ChatPreset{Model: "m", Thinking: "high"}})
	client := radiance.New(server.URL, "")
	if _, err := See(look, client, "m", "Look.", nil); err != nil || !slices.Equal(sent, []asked{{"high", 12300}, {"medium", 6300}}) {
		t.Errorf("a look at a picture asked %v: %v", sent, err)
	}
	// It is remembered, until the model no longer takes what it was asked at instead, and forgotten once it is taken.
	for _, step := range []struct {
		card []string
		want []asked
		at   string
	}{{card, []asked{{"medium", 6300}}, "medium"}, {[]string{"none", "low"}, []asked{{"medium", 6300}, {"high", 12300}, {"low", 2300}}, "low"},
		{[]string{"none", "high"}, []asked{{"low", 2300}, {"high", 12300}}, ""}, {[]string{"none", "high"}, []asked{{"high", 12300}}, ""}} {
		card, sent = step.card, nil
		client.InvalidateModels()
		if _, err := See(look, client, "m", "Look.", nil); err != nil || !slices.Equal(sent, step.want) {
			t.Errorf("once refused, asked %v, want %v: %v", sent, step.want, err)
		}
		if got := Instead(client, "m"); got["high"] != step.at || (len(got) == 1) != (step.at != "") {
			t.Errorf("asked instead: %v, want %s", got, step.at)
		}
	}
}
