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
