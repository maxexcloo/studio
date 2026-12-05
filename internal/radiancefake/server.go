// Package radiancefake serves prebuilt media and deterministic responses for Studio tests.
package radiancefake

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
)

const (
	ImageModel = "fixture-image"
	// VideoModel starts from a picture, as JSON input_reference, like LTX-2.
	VideoModel = "fixture-video"
	// FramesVideoModel reads keyframes and reference images only as file parts, like MiniMax H3.
	FramesVideoModel = "fixture-video-frames"
	ChatModel        = "fixture-chat"
	EmbedModel       = "fixture-embed"
	// ColdModel is listed cold, so its card carries no capabilities.
	ColdModel = "fixture-cold"
	Adapter   = "fixture-adapter"
)

//go:embed testdata/image.png
var png []byte

//go:embed testdata/video.mp4
var mp4 []byte

var imageData = base64.StdEncoding.EncodeToString(png)

func New() http.Handler {
	videos := &videoJobs{jobs: map[string]video{}}
	adapters := &adapterCatalogue{names: map[string]bool{Adapter: true}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		respond(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /v1/models", modelCatalogue)
	mux.HandleFunc("GET /v1/models/{id}", modelCatalogue)
	mux.HandleFunc("POST /v1/images/generations", func(w http.ResponseWriter, r *http.Request) {
		images(w, r, "image_generation")
	})
	mux.HandleFunc("POST /v1/images/edits", func(w http.ResponseWriter, r *http.Request) {
		images(w, r, "image_edit")
	})
	mux.HandleFunc("POST /v1/videos", videos.start)
	mux.HandleFunc("GET /v1/videos", videos.list)
	mux.HandleFunc("GET /v1/videos/{id}", videos.status)
	mux.HandleFunc("GET /v1/videos/{id}/content", videos.content)
	mux.HandleFunc("DELETE /v1/videos/{id}", videos.cancel)
	mux.HandleFunc("GET /v1/loras", adapters.list)
	mux.HandleFunc("POST /v1/loras/validate", adapters.validate)
	mux.HandleFunc("POST /v1/load_lora_adapter", func(w http.ResponseWriter, r *http.Request) {
		adapters.change(w, r, true)
	})
	mux.HandleFunc("POST /v1/unload_lora_adapter", func(w http.ResponseWriter, r *http.Request) {
		adapters.change(w, r, false)
	})
	mux.HandleFunc("POST /v1/chat/completions", chat)
	mux.HandleFunc("POST /v1/embeddings", embeddings)
	return mux
}

type card struct {
	ID           string         `json:"id"`
	Object       string         `json:"object"`
	State        string         `json:"state"`
	Capabilities map[string]any `json:"capabilities,omitempty"`
}

var models = []card{
	{ImageModel, "model", "resident", map[string]any{"image_generation": true, "image_edit": true}},
	{VideoModel, "model", "resident", map[string]any{"video_generation": true, "video_image_cond": true, "video_max_ref_images": 0, "video_max_text": 512, "video_samplers": []string{"euler", "res_multistep"}, "video_audio_shift": 5}},
	{FramesVideoModel, "model", "resident", map[string]any{"video_generation": true, "video_image_cond": false, "video_max_ref_images": 2, "video_max_text": 512}},
	{ChatModel, "model", "resident", map[string]any{"chat": true, "tools": true, "image": true}},
	{EmbedModel, "model", "resident", map[string]any{"embedding": true}},
	{ColdModel, "model", "cold", nil},
}

func modelCatalogue(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if id == "" {
		respond(w, http.StatusOK, map[string]any{"object": "list", "data": models})
		return
	}
	for _, model := range models {
		if model.ID == id {
			respond(w, http.StatusOK, model)
			return
		}
	}
	problem(w, http.StatusNotFound, "unknown model")
}

func decode(w http.ResponseWriter, r *http.Request, destination any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20))
	if err := decoder.Decode(destination); err != nil {
		problem(w, http.StatusBadRequest, "expected a JSON request body")
		return false
	}
	return true
}

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func problem(w http.ResponseWriter, status int, message string) {
	respond(w, status, map[string]any{"error": map[string]string{"message": message}})
}

func event(w http.ResponseWriter, kind string, value any) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if kind != "" {
		if _, err := fmt.Fprintf(w, "event: %s\n", kind); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(w, "data: %s\n\n", payload); err != nil {
		return err
	}
	return http.NewResponseController(w).Flush()
}

func done(w http.ResponseWriter) {
	_, _ = io.WriteString(w, "data: [DONE]\n\n")
	_ = http.NewResponseController(w).Flush()
}

type videoJobs struct {
	mu   sync.Mutex
	next int
	jobs map[string]video
}
