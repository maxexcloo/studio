package civitai

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func TestRateLimitPausesBrowsingForRetryAfterButNotForBackgroundChecks(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "120")
		w.WriteHeader(429)
	}))
	defer upstream.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	s := &service{client: client, cache: &answers{entries: map[string]answer{}}}
	var out any
	if err := s.get(context.WithValue(t.Context(), background{}, true), "/models/1", &out); !errors.Is(err, errBusy) {
		t.Fatalf("background check answered %v", err)
	}
	if !s.cache.paused.IsZero() {
		t.Fatal("a background check paused browsing")
	}
	if err := s.get(t.Context(), "/models/1", &out); !errors.Is(err, errBusy) {
		t.Fatalf("browsing answered %v", err)
	}
	if wait := time.Until(s.cache.paused); wait < 110*time.Second || wait > 120*time.Second {
		t.Fatalf("browsing paused for %v", wait)
	}
}

func TestInstallRefusesFlaggedFilesAndAnnotateMarksInstallTarget(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/model-versions/10":
			io.WriteString(w, `{"id":10,"modelId":1,"name":"v1","model":{"name":"Ink","type":"LORA","nsfw":false},"files":[{"id":1,"name":"ink.safetensors","type":"Model","primary":true,"downloadUrl":"https://civitai.com/api/download/models/10","pickleScanResult":"Danger","virusScanResult":"Success"}]}`)
		case "/model-versions/11":
			io.WriteString(w, `{"id":11,"modelId":1,"name":"v1","model":{"name":"Ink","type":"LORA","nsfw":false},"files":[{"id":2,"name":"ink.safetensors","type":"Model","primary":true,"downloadUrl":"https://civitai.com/api/download/models/11","pickleScanResult":"Success","virusScanResult":"Danger"}]}`)
		case "/model-versions/12":
			io.WriteString(w, `{"id":12,"modelId":1,"name":"v2","availability":"EarlyAccess","model":{"name":"Ink","type":"LORA","nsfw":false},"files":[{"id":3,"name":"ink.safetensors","type":"Model","primary":true,"downloadUrl":"https://civitai.com/api/download/models/12","pickleScanResult":"Success","virusScanResult":"Success"}]}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer upstream.Close()
	client, err := remote.New(upstream.URL, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	s := &service{
		Services: plugin.Services{Agent: &agent.Client{}},
		client:   client,
		cache:    &answers{entries: map[string]answer{}},
	}
	for id, why := range map[string]string{"10": "flagged", "11": "flagged", "12": "early access"} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "/versions/"+id+"/install", nil)
		r.SetPathValue("id", id)
		plugin.HandleStatus(202, s.install).Serve(w, r, store.Account{Role: store.Administrator})
		if w.Code != 422 || !strings.Contains(w.Body.String(), why) {
			t.Fatalf("version %s should be refused with 422, got %d: %s", id, w.Code, w.Body)
		}
	}
	// A version stays in early access until the end Civitai names has passed.
	if !early(modelVersion{EarlyAccessEndsAt: "2999-01-01T00:00:00.000Z"}) || early(modelVersion{Availability: "Public", EarlyAccessEndsAt: "2020-01-01T00:00:00.000Z"}) {
		t.Fatal("early access should follow Civitai's availability and end date")
	}
	if got := markdown(`<h2>Use</h2><p>First &amp; <b>bold</b> at <a href="https://example.com/a">the page</a><br>next</p><ul><li>One</li><li><em>Two</em></li></ul>`); got != "### Use\n\nFirst & **bold** at [the page](https://example.com/a)\nnext\n\n- One\n- *Two*" {
		t.Fatalf("description = %q", got)
	}
	// weights marks the primary safetensors Model file as the install target.
	models := []model{{
		ID: 1, Name: "Ink", Type: "LORA",
		Versions: []modelVersion{{
			ID: 10, Name: "v1",
			Files: []modelFile{
				{ID: 1, Name: "notes.txt", Type: "Training Data"},
				{ID: 2, Name: "ink.safetensors", Type: "Model", Primary: true},
			},
		}},
	}}
	if file := weights(models[0].Versions[0]); file == nil || file.ID != 2 {
		t.Fatalf("weights picked %+v, want file 2", file)
	} else {
		file.Install = true
	}
	raw, _ := json.Marshal(models[0].Versions[0].Files)
	if !strings.Contains(string(raw), `"id":2`) || !strings.Contains(string(raw), `"install":true`) {
		t.Fatalf("encoded files missing install marker: %s", raw)
	}
}
