package provider

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Radiance refuses guidance past a model's off value without a negative prompt, so such a request
// names an empty one, unless it names its own or the model, guided by default, has one.
func TestGuidanceNamesANegativePrompt(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ card, sent, want string }{
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"guidance_scale":3}`, `""`},
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"true_cfg_scale":3}`, `""`},
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"guidance_scale":1}`, ``},
		{`"image_negative_prompt":false,"image_guidance_off":0`, `{"guidance_scale":1}`, `""`},
		{`"image_negative_prompt":false,"image_guidance_off":1`, `{"guidance_scale":3,"negative_prompt":"blur"}`, `"blur"`},
		{`"image_negative_prompt":true,"image_guidance_off":1`, `{"guidance_scale":3}`, ``},
		{`"image_generation":true`, `{"guidance_scale":3}`, `""`},
		{`"image_negative_prompt":false`, `{"guidance_scale":3}`, ``},
		{`"image_generation":true`, `{"prompt":"a"}`, ``},
	} {
		var card radiance.Model
		request := map[string]json.RawMessage{}
		if err := json.Unmarshal([]byte(`{"capabilities":{`+c.card+`}}`), &card); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(c.sent), &request); err != nil {
			t.Fatal(err)
		}
		if nameNegative(request, card); string(request["negative_prompt"]) != c.want {
			t.Fatalf("%s on %s sent negative_prompt %s, want %s", c.sent, c.card, request["negative_prompt"], c.want)
		}
	}
}

// Radiance lists a cold model without capabilities after it restarts, so every read of its cards
// takes those it last listed: the model stays a candidate to switch to, and one guided by default
// keeps its own negative prompt.
func TestAColdModelKeepsTheCapabilitiesLastListed(t *testing.T) {
	t.Parallel()
	db := testsqlite.OpenStore(t)
	if err := db.Models.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"cold": json.RawMessage(`{"image_generation":true,"image_negative_prompt":true}`)}); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data":[{"id":"cold"},{"id":"new"}]}`))
	}))
	defer server.Close()
	client := radiance.New(server.URL, "")
	client.Fits = db.Models
	cards, err := fleet.Cards(t.Context(), client)
	if err != nil {
		t.Fatal(err)
	}
	if capability.ModelCapabilities(cards["cold"]).Kind != "image" || capability.ModelCapabilities(cards["new"]).Kind != "unknown" {
		t.Fatalf("cold reads %q and new %q", capability.ModelCapabilities(cards["cold"]).Kind, capability.ModelCapabilities(cards["new"]).Kind)
	}
	request := map[string]json.RawMessage{"guidance_scale": json.RawMessage("3")}
	if nameNegative(request, cards["cold"]); request["negative_prompt"] != nil {
		t.Fatalf("a cold model guided by default was sent negative_prompt %s", request["negative_prompt"])
	}
}
