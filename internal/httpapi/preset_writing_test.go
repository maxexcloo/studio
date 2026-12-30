package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// presetGateway is a cloud gateway that keeps each chat request. The model "cloud/refuses" declines
// every one and "cloud/fails" rejects them.
type presetGateway struct {
	mu   sync.Mutex
	sent []map[string]any
}

func (g *presetGateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/v1/models" {
		models := []string{}
		for _, id := range []string{"writes", "refuses", "fails", "open-uncensored"} {
			models = append(models, `{"id":"cloud/`+id+`","architecture":{"output_modalities":["text"]}}`)
		}
		io.WriteString(w, `{"data":[`+strings.Join(models, ",")+`]}`)
		return
	}
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	g.mu.Lock()
	g.sent = append(g.sent, body)
	g.mu.Unlock()
	reply := `{"text":"a tidy gum tree"}`
	switch body["model"] {
	case "cloud/fails":
		http.Error(w, `{"error":{"message":"broken"}}`, http.StatusBadRequest)
		return
	case "cloud/refuses":
		reply = "I'm sorry, but I can't help with that."
	}
	text, _ := json.Marshal(reply)
	if body["stream"] == true {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", text)
		return
	}
	fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, text)
}

// take returns the requests since it was last asked, and the models in the order they were asked, each
// once as a rejected request goes again without a reasoning effort.
func (g *presetGateway) take() (sent []map[string]any, models string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	sent, g.sent = g.sent, nil
	names := []string{}
	for _, body := range sent {
		names = append(names, body["model"].(string))
	}
	return sent, strings.Join(slices.Compact(names), " ")
}

func presetStudio(t *testing.T) (apitest.Fixture, *presetGateway) {
	t.Helper()
	g := &presetGateway{}
	gateway := httptest.NewServer(g)
	t.Cleanup(gateway.Close)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	return apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	}), g
}

func savePresets(t *testing.T, f apitest.Fixture, textModel string, presets ...settings.ChatPreset) {
	t.Helper()
	body, err := json.Marshal(map[string]any{"chatPresets": presets, "textModel": textModel})
	if err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "PATCH", "/api/preferences", string(body), nil, 200).Body.Close()
}

// A preset as the account's text model writes for Studio with its whole setup, and its fallback takes
// over with the same after a failure and a refusal.
func TestAPresetWritesForStudio(t *testing.T) {
	t.Parallel()
	f, g := presetStudio(t)
	events := apitest.Stream(t, f, "")
	temperature, topP := 0.2, 0.6
	for _, c := range []struct {
		model, fallback, asked string
		sampled                bool
	}{
		{"cloud/writes", "", "cloud/writes", true},
		{"cloud/writes", "", "cloud/writes", false},
		{"cloud/fails", "cloud/writes", "cloud/fails cloud/writes", true},
		{"cloud/refuses", "cloud/writes", "cloud/refuses cloud/writes", true},
	} {
		p := settings.ChatPreset{Name: "Helper", Model: c.model, FallbackModel: c.fallback, Instructions: "Favor quiet scenes."}
		if c.sampled {
			p.Temperature, p.TopP = &temperature, &topP
		}
		savePresets(t, f, "preset:own:Helper", p)
		g.take()
		apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","enhance":"improve:tidy"}}`, nil, 202).Body.Close()
		apitest.EventOf(t, events, "job.done")
		sent, asked := g.take()
		if !strings.HasPrefix(asked, c.asked) {
			t.Errorf("%s with fallback %q: asked %q, want %q", c.model, c.fallback, asked, c.asked)
		}
		for _, body := range sent {
			text, _ := json.Marshal(body["messages"])
			if !strings.Contains(string(text), "Favor quiet scenes.") {
				t.Errorf("%v wrote without the preset's instructions", body["model"])
			}
			if _, ok := body["top_p"]; ok != c.sampled || ok && (body["top_p"] != topP || body["temperature"] != temperature) {
				t.Errorf("sampled %v: %v was sent temperature %v and top_p %v", c.sampled, body["model"], body["temperature"], body["top_p"])
			}
		}
	}
}

// Presets list with the text models as their own model's entry, within the account's access, and one
// given as a chat's model sets the chat up until another model is picked.
func TestPresetsListAndSetUpChats(t *testing.T) {
	t.Parallel()
	f, _ := presetStudio(t)
	temperature := 0.2
	savePresets(t, f, "preset:own:Helper",
		settings.ChatPreset{Name: "Helper", Model: "cloud/writes", FallbackModel: "cloud/refuses", Thinking: "high", Instructions: "Be brief.", Temperature: &temperature},
		settings.ChatPreset{Name: "Open", Model: "cloud/open-uncensored"},
		settings.ChatPreset{Name: "Marked", Model: "cloud/writes", Uncensored: true},
		settings.ChatPreset{Name: "Gone", Model: "cloud/gone"})
	type entry struct {
		ID, Name string
		Preset   *struct{ Model, Name string }
	}
	listed := func() (presets, fallback string) {
		t.Helper()
		out := apitest.ReadJSON[struct {
			Default string
			Data    []entry
		}](t, apitest.Request(t, f, "GET", "/api/assistant/models", "", nil, 200))
		names := []string{}
		for _, e := range out.Data {
			if e.Preset != nil {
				names = append(names, e.ID+"="+e.Preset.Model)
			}
		}
		return strings.Join(names, " "), out.Default
	}
	if presets, usual := listed(); presets != "preset:own:Helper=cloud/writes preset:own:Open=cloud/open-uncensored preset:own:Marked=cloud/writes" || usual != "preset:own:Helper" {
		t.Errorf("listed %q, default %q", presets, usual)
	}

	const path = "/api/plugins/chat/conversations"
	c := apitest.ReadJSON[wire.Conversation](t, apitest.Request(t, f, "POST", path, `{"model":"preset:own:Helper"}`, nil, 201))
	if c.Model != "cloud/writes" || c.FallbackModel != "cloud/refuses" || c.Thinking != "high" || c.Instructions != "Be brief." || c.Temperature == nil || *c.Temperature != temperature {
		t.Errorf("a chat made with a preset is %+v", c)
	}
	c = apitest.ReadJSON[wire.Conversation](t, apitest.Request(t, f, "PUT", path+"/"+c.ID, `{"model":"cloud/refuses"}`, nil, 200))
	if c.Model != "cloud/refuses" || c.FallbackModel != "" || c.Temperature != nil || c.Instructions != "Be brief." {
		t.Errorf("another model should drop the preset's sampling and fallback alone: %+v", c)
	}
	c = apitest.ReadJSON[wire.Conversation](t, apitest.Request(t, f, "PUT", path+"/"+c.ID, `{"model":"cloud/writes","temperature":0.5,"topP":0.5,"fallbackModel":"cloud/fails"}`, nil, 200))
	if c.FallbackModel != "cloud/fails" || c.TopP == nil || *c.TopP != 0.5 || c.Temperature == nil || *c.Temperature != 0.5 {
		t.Errorf("a preset's whole setup should be taken with its model: %+v", c)
	}
	apitest.Request(t, f, "PUT", path+"/"+c.ID, `{"model":"cloud/writes","temperature":3}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PUT", path+"/"+c.ID, `{"model":"preset:own:Missing"}`, nil, 400).Body.Close()

	apitest.Request(t, f, "PUT", "/api/me/features", `{"uncensoredModels":false}`, nil, 200).Body.Close()
	if presets, _ := listed(); presets != "preset:own:Helper=cloud/writes" {
		t.Errorf("without uncensored models: listed %q", presets)
	}
	for _, id := range []string{"Open", "Marked"} {
		apitest.Request(t, f, "PUT", path+"/"+c.ID, `{"model":"preset:own:`+id+`"}`, nil, 400).Body.Close()
	}
}
