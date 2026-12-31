package radiance

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestSpeechRecognitionIsNotChat(t *testing.T) {
	t.Parallel()
	var models []Model
	if err := json.Unmarshal([]byte(`[
		{"id":"asr","state":"resident","capabilities":{"chat":true,"audio":true,"documents":false,"tools":false}},
		{"id":"hears","state":"resident","capabilities":{"chat":true,"audio":true,"tools":true}},
		{"id":"plain","state":"resident","capabilities":{"chat":true}}
	]`), &models); err != nil {
		t.Fatal(err)
	}
	for i, want := range []bool{false, true, true} {
		if models[i].Capabilities.Chat != want {
			t.Errorf("%s: chat = %v, want %v", models[i].ID, !want, want)
		}
	}
	if got, _ := ResidentChat(models, "asr"); got != "hears" {
		t.Errorf("ResidentChat = %q, want hears", got)
	}

	// A card that says only its kind takes the capabilities it last listed.
	cold := Model{ID: "asr", Card: json.RawMessage(`{"id":"asr","capabilities":{"chat":true}}`)}
	cold.Capabilities.Chat = true
	if !cold.Recall(json.RawMessage(`{"chat":true,"audio":true,"tools":false}`)) || cold.Capabilities.Chat {
		t.Error("a recalled speech recognition model is offered as chat")
	}
}

func TestModelsCacheInvalidatesOnFleetWriteAndParsesCardFields(t *testing.T) {
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			n := hits.Add(1)
			fmt.Fprintf(w, `{"object":"list","data":[{"id":"m-%d","state":"resident","capabilities":{"image_generation":true,"image_guidance_off":1.0,"image_rebalance":[false,true,"legacy","balanced"],"video_latent_upscale_max":2.0,"video_upscale_refine_steps":3}}]}`, n)
			return
		}
		w.WriteHeader(200)
		fmt.Fprint(w, `{}`)
	}))
	defer server.Close()
	c := New(server.URL, "key")
	c.ModelsTTL = time.Minute
	first, err := c.Models(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	second, err := c.Models(t.Context())
	if err != nil || string(first) != string(second) || hits.Load() != 1 {
		t.Fatalf("expected cached /v1/models hit, hits=%d", hits.Load())
	}
	var parsed struct{ Data []Model }
	if err := json.Unmarshal(first, &parsed); err != nil || len(parsed.Data) != 1 {
		t.Fatalf("unmarshal models: %v", err)
	}
	caps := parsed.Data[0].Capabilities
	if caps.ImageGuidanceOff == nil || *caps.ImageGuidanceOff != 1.0 || len(caps.ImageRebalance) != 4 ||
		caps.VideoLatentUpscaleMax != 2.0 || caps.VideoUpscaleRefineSteps != 3 {
		t.Fatalf("new card fields not parsed: %+v", caps)
	}
	if err := c.Reload(t.Context()); err != nil {
		t.Fatal(err)
	}
	third, err := c.Models(t.Context())
	if err != nil || string(third) == string(first) || hits.Load() != 2 {
		t.Fatalf("expected /v1/models refresh after Reload, hits=%d", hits.Load())
	}
}
