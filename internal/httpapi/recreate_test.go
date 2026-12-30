package httpapi_test

import (
	"bytes"
	"encoding/base64"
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
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat"
	"github.com/maxexcloo/studio/internal/plugins/cloud"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Recreate With AI describes an image without a prompt once with a chat model that reads images,
// writes the prompt for the chosen model with its prompting guide in the background, sizes it
// within the model's limits, and keeps both so asking again is instant.
func TestRecreateWithAIDescribesOnceAndWritesForTheModel(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var described, wrote int
	var instruction, description string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			data, _ := io.ReadAll(r.Body)
			var body map[string]any
			_ = json.Unmarshal(data, &body)
			messages := body["messages"].([]any)
			mu.Lock()
			if bytes.Contains(data, []byte(`"image_url"`)) {
				described++
				// Reading an image is a plain reply, with thinking off as Radiance reads it.
				if !bytes.Contains(data, []byte(`"reasoning_effort":"none"`)) {
					t.Errorf("an image was read with thinking on: %s", data)
				}
			} else {
				wrote++
				last := messages[len(messages)-1].(map[string]any)
				instruction, description = messages[0].(map[string]any)["content"].(string), last["content"].(string)
				last["content"] = `fixture:reply {"prompt":"A lone gum tree at dusk, low angle, 35mm","negative":"blurry, watermark"}`
				data, _ = json.Marshal(body)
			}
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	calls := func() (int, int, string) {
		mu.Lock()
		defer mu.Unlock()
		return described, wrote, instruction + "\n" + description
	}
	library := "/api/library/items/"
	// A model without a family files its guide under its own ID.
	apitest.Request(t, f, "PUT", library+"guides/"+radiancefake.InpaintModel, `{"name":"Painterly","data":{"instruction":"Lead with the medium."}}`, nil, 201).Body.Close()
	upload, err := f.Files.Ingest(t.Context(), "", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png", Origin: "upload", Width: 1200, Height: 800},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))})
	if err != nil {
		t.Fatal(err)
	}
	path := func(model string) string {
		return fmt.Sprintf("/api/assistant/recreate/%d?model=%s", upload.ID, model)
	}
	type written struct {
		MediaID                       int64
		Model, Prompt, Negative, Size string
		Error                         string
	}
	events := apitest.Stream(t, f, "")
	ask := func(model string) written {
		apitest.Request(t, f, "GET", path(model), "", nil, 202).Body.Close()
		var out written
		if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.recreation").Data, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	first := ask(radiancefake.InpaintModel)
	var width, height int
	if _, err := fmt.Sscanf(first.Size, "%dx%d", &width, &height); err != nil {
		t.Fatal(err)
	}
	if first.MediaID != upload.ID || first.Model != radiancefake.InpaintModel || first.Prompt != "A lone gum tree at dusk, low angle, 35mm" || first.Negative != "blurry, watermark" || first.Error != "" {
		t.Fatalf("recreation: %+v", first)
	}
	if width%16 != 0 || height%16 != 0 || width*height > 256*256 || width <= height {
		t.Fatalf("size %q is not the upload's landscape shape within the model's limits", first.Size)
	}
	if d, w, text := calls(); d != 1 || w != 1 || !strings.Contains(text, "Lead with the medium.") || !strings.Contains(text, "A small synthetic landscape") {
		t.Fatalf("described %d and wrote %d times; instruction %q", d, w, text)
	}
	again := apitest.ReadJSON[written](t, apitest.Request(t, f, "GET", path(radiancefake.InpaintModel), "", nil, 200))
	if d, w, _ := calls(); again != first || d != 1 || w != 1 {
		t.Fatalf("asking again: %+v, described %d and wrote %d times", again, d, w)
	}
	// A model whose card doesn't say it applies a negative prompt gets none written for it.
	other := ask(radiancefake.ImageModel)
	if d, w, text := calls(); other.Model != radiancefake.ImageModel || other.Prompt == "" || other.Negative != "" || d != 1 || w != 2 ||
		strings.Contains(text, "negative") {
		t.Fatalf("another model: %+v, described %d and wrote %d times; instruction %q", other, d, w, text)
	}

	generated := generated(t, f, "a gum tree")
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/assistant/recreate/%d?model=%s", generated.ID, radiancefake.ImageModel), "", nil, 400).Body.Close()
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/assistant/recreate/%d?model=%s", upload.ID, radiancefake.ChatModel), "", nil, 400).Body.Close()
}

// Recreate With AI also recreates a video without a prompt (such as an imported Reddit or Civitai
// clip): it describes the clip from sampled frames, writes a prompt for the chosen video model,
// clamps the duration to the model's limits, caches it, and rejects image models.
func TestRecreateWithAIDescribesAndWritesForAVideo(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var mu sync.Mutex
	var described, wrote int
	var instruction string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			data, _ := io.ReadAll(r.Body)
			var body map[string]any
			_ = json.Unmarshal(data, &body)
			messages := body["messages"].([]any)
			mu.Lock()
			if bytes.Contains(data, []byte(`"image_url"`)) {
				described++
			} else {
				wrote++
				instruction = messages[0].(map[string]any)["content"].(string)
				last := messages[len(messages)-1].(map[string]any)
				last["content"] = `fixture:reply {"prompt":"A gull glides past weathered pier pilings as waves roll in."}`
				data, _ = json.Marshal(body)
			}
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(data))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	// Ingest a tiny real WebM clip as an imported Reddit video with no prompt.
	const tinyWebM = "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAPREU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggE0TbuMU6uEHFO7a1OsggO77AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAeQAAAAAAABZUrmvZrgEAAAAAAABQ14EBc8WI4o2ZzNcKub6cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JKwggFouoICgJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn+nNzn2PAgGfImUWjh0VOQ09ERVJEh4xMYXZmNjMuMS4xMDJzc9VjwItjxYjijZnM1wq5vmfIoEWjh0VOQ09ERVJEh5NMYXZjNjMuMS4xMDIgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC40MDAwMDAwMDAAH0O2dUIC54EAo0HGgQAAgBA0AJ0BKmgBgAIARwiFhYiFhIgCAgJ1qgP4AgaGhajD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TnD2TlwAP77aJf/PTNeYP8nP/25H+3I/25H/7bCAKO0gQDIAJEFAAUQsAAYABhYL/QX+gYGC/0DAAiABAeHP1uLxNHgzFRRGHP1uLxNHgzFRREAABxTu2uRu4+zgQC3iveBAfGCAbPwgQM="
	raw, err := base64.StdEncoding.DecodeString(tinyWebM)
	if err != nil {
		t.Fatal(err)
	}
	imported, err := f.Files.Ingest(t.Context(), "", media.Input{
		Record: items.Media{AccountID: 1, Kind: "video", MIME: "video/webm", Origin: "reddit", Width: 360, Height: 640, Duration: 6.2, Title: "Harbour gull"},
		Body:   io.NopCloser(bytes.NewReader(raw)),
	})
	if err != nil {
		t.Fatal(err)
	}
	// A video cannot be recreated on a chat model.
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/assistant/recreate/%d?model=%s", imported.ID, radiancefake.ChatModel), "", nil, 400).Body.Close()

	events := apitest.Stream(t, f, "")
	path := fmt.Sprintf("/api/assistant/recreate/%d?model=%s", imported.ID, radiancefake.VideoModel)
	apitest.Request(t, f, "GET", path, "", nil, 202).Body.Close()
	var out struct {
		MediaID int64
		Model   string
		Prompt  string
		Seconds float64
		Error   string
	}
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.recreation").Data, &out); err != nil {
		t.Fatal(err)
	}
	if out.MediaID != imported.ID || out.Model != radiancefake.VideoModel || out.Prompt != "A gull glides past weathered pier pilings as waves roll in." || out.Error != "" {
		t.Fatalf("video recreation: %+v", out)
	}
	if out.Seconds < 1 || out.Seconds > 11 {
		t.Fatalf("expected clamped duration within fixture video range, got %v", out.Seconds)
	}
	mu.Lock()
	d, w, instr := described, wrote, instruction
	mu.Unlock()
	if d != 1 || w != 1 || !strings.Contains(instr, "video model "+radiancefake.VideoModel) {
		t.Fatalf("described=%d wrote=%d instruction=%q", d, w, instr)
	}
	again := apitest.ReadJSON[struct {
		MediaID int64
		Model   string
		Prompt  string
		Seconds float64
	}](t, apitest.Request(t, f, "GET", path, "", nil, 200))
	if again.Prompt != out.Prompt || again.Seconds != out.Seconds {
		t.Fatalf("cached video recreation mismatch: %+v vs %+v", again, out)
	}
	// A video can also recreate its opening frame first on an image model, reusing the cached description.
	imgPath := fmt.Sprintf("/api/assistant/recreate/%d?model=%s", imported.ID, radiancefake.ImageModel)
	apitest.Request(t, f, "GET", imgPath, "", nil, 202).Body.Close()
	var imgOut struct {
		MediaID int64
		Model   string
		Prompt  string
		Size    string
		Seconds float64
		Error   string
	}
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.recreation").Data, &imgOut); err != nil {
		t.Fatal(err)
	}
	if imgOut.Model != radiancefake.ImageModel || imgOut.Prompt == "" || imgOut.Size == "" || imgOut.Seconds != 0 || imgOut.Error != "" {
		t.Fatalf("opening-frame image recreation: %+v", imgOut)
	}
	mu.Lock()
	d, w, instr = described, wrote, instruction
	mu.Unlock()
	if d != 1 || w != 2 || !strings.Contains(instr, "opening frame of a video clip") {
		t.Fatalf("opening-frame call should reuse description: described=%d wrote=%d instruction=%q", d, w, instr)
	}
}

// A cloud model that reads images reads the image through the Cloud plugin's chat gateway, as
// content parts, in place of Radiance's, while the Text model can't read it.
func TestRecreateWithAIReadsImagesWithACloudVisionModel(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var cloudModels []string
	localVision := 0
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"cloud/fixture-text","architecture":{"input_modalities":["text"],"output_modalities":["text"]}},`+
				`{"id":"cloud/fixture-vision","architecture":{"input_modalities":["text","image"],"output_modalities":["text"]}}]}`)
			return
		}
		data, _ := io.ReadAll(r.Body)
		var body struct{ Model string }
		_ = json.Unmarshal(data, &body)
		reply := `{"prompt":"A red barn at noon","negative":""}`
		if bytes.Contains(data, []byte(`"image_url"`)) {
			body.Model, reply = body.Model+" with the image", "A red barn under a noon sun."
		}
		mu.Lock()
		cloudModels = append(cloudModels, body.Model)
		mu.Unlock()
		content, _ := json.Marshal(reply)
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, content)
	}))
	t.Cleanup(gateway.Close)
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if bytes.Contains(data, []byte(`"image_url"`)) {
			mu.Lock()
			localVision++
			mu.Unlock()
		}
		r.Body = io.NopCloser(bytes.NewReader(data))
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	}, func(s *plugin.Services) {
		s.Assistant.Model = "cloud/fixture-text"
	})
	upload, err := f.Files.Ingest(t.Context(), "", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png", Origin: "upload"},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))})
	if err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "GET", fmt.Sprintf("/api/assistant/recreate/%d?model=%s", upload.ID, radiancefake.ImageModel), "", nil, 202).Body.Close()
	var out struct{ Prompt string }
	if err := json.Unmarshal(apitest.EventOf(t, events, "assistant.recreation").Data, &out); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if out.Prompt != "A red barn at noon" || !slices.Equal(cloudModels, []string{"cloud/fixture-vision with the image", "cloud/fixture-text"}) || localVision != 0 {
		t.Fatalf("prompt %q; cloud asked %v; Radiance read the image %d times", out.Prompt, cloudModels, localVision)
	}
}

// A cloud writer writes Animate's motion prompt through the Cloud plugin's gateway, and a refusal
// reaches the person with the gateway's reason.
func TestAnimateWritesMotionWithACloudWriter(t *testing.T) {
	t.Parallel()
	var refuse sync.Mutex
	refusing := false
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			io.WriteString(w, `{"data":[{"id":"cloud/fixture-text","architecture":{"output_modalities":["text"]}}]}`)
			return
		}
		refuse.Lock()
		defer refuse.Unlock()
		if refusing {
			w.WriteHeader(http.StatusBadRequest)
			io.WriteString(w, `{"error":{"message":"the writer is over its quota"}}`)
			return
		}
		// The gateway streams as Radiance does.
		w.Header().Set("Content-Type", "text/event-stream")
		if body, _ := io.ReadAll(r.Body); namesIdeas(w, string(body), "the branches sway in a light wind") {
			return
		}
		io.WriteString(w, `data: {"choices":[{"index":0,"delta":{"content":"{\"prompt\":\"The branches sway in a light wind.\"}"},"finish_reason":null}]}`+"\n\n"+
			`data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`+"\n\ndata: [DONE]\n\n")
	}))
	t.Cleanup(gateway.Close)
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"chat": chat.Plugin{}, "cloud": cloud.Plugin{}}, map[string]config.Plugin{
		"chat": {Enabled: true},
		"cloud": {Enabled: true, Settings: map[string]any{"url": "http://media.invalid", "api-key-env": "STUDIO_TEST_CLOUD",
			"chat": map[string]any{"url": gateway.URL, "api-key-env": "STUDIO_TEST_CLOUD"}}},
	})
	upload, err := f.Files.Ingest(t.Context(), "", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png", Origin: "upload"},
		Body: io.NopCloser(base64.NewDecoder(base64.StdEncoding, strings.NewReader(apitest.PNG)))})
	if err != nil {
		t.Fatal(err)
	}
	write := func() struct {
		Prompts []struct{ Prompt, Error string }
	} {
		body := fmt.Sprintf(`{"ids":[%d],"model":"cloud/fixture-text","generationModel":%q,"seconds":5}`, upload.ID, radiancefake.VideoModel)
		return apitest.ReadJSON[struct {
			Prompts []struct{ Prompt, Error string }
		}](t, apitest.Request(t, f, "POST", "/api/assistant/animate/prompts", body, nil, 200))
	}
	if out := write(); len(out.Prompts) != 1 || out.Prompts[0].Prompt != "The branches sway in a light wind." {
		t.Fatalf("the cloud writer wrote no motion prompt: %+v", out)
	}
	refuse.Lock()
	refusing = true
	refuse.Unlock()
	if out := write(); len(out.Prompts) != 1 || !strings.Contains(out.Prompts[0].Error, "the writer is over its quota") {
		t.Fatalf("the writer's refusal lost its reason: %+v", out)
	}
}
