package asking

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

func number(v float64) *float64 { return &v }

// A Radiance request carries the preset's setup, and no sampling where none is set.
func TestPresetSetsUpARadianceRequest(t *testing.T) {
	t.Parallel()
	var sent map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = map[string]any{}
		if r.Method == http.MethodPost {
			_ = json.NewDecoder(r.Body).Decode(&sent)
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
			return
		}
		io.WriteString(w, `{"data":[]}`)
	}))
	t.Cleanup(upstream.Close)
	client := radiance.New(upstream.URL, "")
	messages := []radiance.ChatMessage{{Role: "system", Content: "Reply with JSON."}, {Role: "user", Content: "Write it"}}
	ask := func(p *Preset) string {
		t.Helper()
		if _, err := Ask(WithPreset(t.Context(), p), client, "writer", messages, nil, nil); err != nil {
			t.Fatal(err)
		}
		return sent["messages"].([]any)[0].(map[string]any)["content"].(string)
	}
	system := ask(&Preset{ChatPreset: settings.ChatPreset{Model: "writer", Instructions: "Be brief.", Variety: "high", Temperature: number(0), TopP: number(0.9)}})
	if sent["temperature"] != 0.0 || sent["top_p"] != 0.9 || !strings.Contains(system, "Be brief.") || !strings.Contains(system, strings.TrimSpace(Variety["high"])) || !strings.HasSuffix(system, "Reply with JSON.") {
		t.Errorf("the preset's setup should be sent: %v", sent)
	}
	for name, p := range map[string]*Preset{
		"no sampling":   {ChatPreset: settings.ChatPreset{Model: "writer"}},
		"another model": {ChatPreset: settings.ChatPreset{Model: "other", Instructions: "Be brief.", Temperature: number(1), TopP: number(1)}},
	} {
		system = ask(p)
		if _, ok := sent["temperature"]; ok || sent["top_p"] != nil || system != "Reply with JSON." {
			t.Errorf("%s: nothing should be added: %v", name, sent)
		}
	}
}

// A preset sets up what is written, not what only reads or sorts, and says how prompts differ only where one reply
// holds several that are its to tell apart. Every job a request goes out as is listed, so a new one is placed on purpose.
func TestAPresetLeavesReadingAlone(t *testing.T) {
	t.Parallel()
	p := &Preset{ChatPreset: settings.ChatPreset{Model: "writer", Instructions: "Be brief.", Variety: "high", Temperature: number(1.2)}}
	check := func(voice, varies bool, jobs ...string) {
		for _, job := range jobs {
			ctx := WithJob(WithPreset(t.Context(), p), job)
			usual := Temperature(ctx)
			ctx, messages := Prepared(ctx, "writer", []radiance.ChatMessage{{Role: "system", Content: "Reply with JSON."}})
			said, at := messages[0].Content, Temperature(ctx)
			if strings.Contains(said, "Be brief.") != voice || strings.Contains(said, strings.TrimSpace(Variety["high"])) != varies ||
				!voice && at != usual || voice && *at != 1.2 {
				t.Errorf("%s: told %q at %v", job, said, at)
			}
		}
	}
	check(false, false, "benchmark", "caption", "character-check", "describe", "gallery-title", "guide", "ideas-digest", "inspect", "library-fill",
		"loras", "quality", "saved", "summary", "taste-themes", "taste-tidy", "template-pick")
	check(true, false, "ask-change", "avoid", "brief", "character", "chat-prompts", "dream", "dream-proposal", "enhance-batch", "fix", "ideas-prompt",
		"moodboard", "motion", "name", "negative", "next-messages", "next-steps", "recreate", "rewrite", "run-name", "storyboard", "style", "suggest", "title")
	check(true, true, "chat", "ideas")
}
