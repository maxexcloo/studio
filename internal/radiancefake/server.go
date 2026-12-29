// Package radiancefake serves prebuilt media and deterministic responses for Studio tests.
package radiancefake

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
)

const (
	ImageModel = "fixture-image"
	// InpaintModel's card states masked edits and its image limits, as Radiance's cards do; the
	// other fixtures' cards predate them.
	InpaintModel = "fixture-inpaint"
	// VideoModel starts from a picture, as JSON input_reference, like LTX-2.
	VideoModel = "fixture-video"
	// FramesVideoModel reads keyframes and reference images only as file parts, like MiniMax H3.
	FramesVideoModel = "fixture-video-frames"
	ChatModel        = "fixture-chat"
	// ChatContext is ChatModel's context in tokens: room for Studio's tools and a few long messages.
	ChatContext = 32768
	EmbedModel  = "fixture-embed"
	// ColdModel is listed cold, with the capabilities its card carries before it first loads.
	ColdModel = "fixture-cold"
	Adapter   = "fixture-adapter"
	// OtherAdapter is made for ColdModel's base, which ImageModel doesn't take.
	OtherAdapter = "fixture-other-adapter"
	// PoolModel is a virtual pool over PoolOneCard, PoolRefs and PoolFast, which routes a request
	// with more references than PoolOneCard takes to PoolRefs.
	PoolModel   = "fixture-pool"
	PoolOneCard = "fixture-pool-1card"
	PoolRefs    = "fixture-pool-refs"
	PoolFast    = "fixture-pool-fast"
)

const poolOneCardReferences = 3

// Each adapter is rank 16, and the image model's slots keep rank 64 exact, so four fit together.
const (
	adapterRank   = 16
	imageLoRARank = 64
	// coldLoRARank holds one adapter, which the cold model's card states while it is closed.
	coldLoRARank = 16
)

//go:embed testdata/image.png
var png []byte

//go:embed testdata/video.mp4
var mp4 []byte

var imageData = base64.StdEncoding.EncodeToString(png)

func New() http.Handler { return serve(nil, &Fleet{}, nil) }

// WithSamples serves the fixtures with the pictures and clips of files in place of the fixture's
// own, for screenshots: a prompt with a file's name among its words gets that file, as `jetty.jpg`
// answers "A jetty at low tide" and `clouds.mp4` a video of clouds, and any other prompt the next
// of them in turn.
func WithSamples(files fs.FS) http.Handler { return serve(nil, &Fleet{}, files) }

// unnamed counts the samples given to prompts that name none, so each gets the next.
var unnamed atomic.Int64

// sample is the file with ext among files for prompt, or nil without files.
func sample(files fs.FS, prompt, ext string) []byte {
	if files == nil {
		return nil
	}
	names, _ := fs.Glob(files, "*"+ext)
	if len(names) == 0 {
		return nil
	}
	words := strings.FieldsFunc(strings.ToLower(prompt), func(r rune) bool { return !unicode.IsLetter(r) })
	name := names[int(unnamed.Add(1))%len(names)]
	for _, named := range names {
		if slices.Contains(words, strings.TrimSuffix(named, ext)) {
			name = named
			break
		}
	}
	data, _ := fs.ReadFile(files, name)
	return data
}

// WithFleet serves the fixtures with fleet's load and admission queue.
func WithFleet(fleet *Fleet) http.Handler { return serve(nil, fleet, nil) }

// Cold serves the fixtures with ChatModel cold: the first chat asks Radiance to load it, which takes
// load. Meanwhile its card and the fleet say loading, and a streamed chat gets its event stream at once with a
// keepalive comment every keepalive, as Radiance's router sends.
func Cold(load, keepalive time.Duration) http.Handler {
	return serve(&loader{load: load, keepalive: keepalive, state: "cold", open: make(chan struct{})}, &Fleet{}, nil)
}

// Counted is h with a count of the chat replies it was asked for.
func Counted(h http.Handler) (http.Handler, *atomic.Int32) {
	asked := &atomic.Int32{}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/chat/completions" {
			asked.Add(1)
		}
		h.ServeHTTP(w, r)
	}), asked
}

func serve(chatLoad *loader, fleet *Fleet, samples fs.FS) http.Handler {
	fleet.chat = chatLoad
	videos := &videoJobs{jobs: map[string]video{}, samples: samples}
	adapters := &adapterCatalogue{names: map[string]string{Adapter: imageBase, OtherAdapter: coldBase}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", dashboard)
	mux.HandleFunc("GET /dashboard", dashboard)
	mux.HandleFunc("GET /history", fleet.history)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		respond(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	catalogue := func(w http.ResponseWriter, r *http.Request) { modelCatalogue(w, r, chatLoad) }
	mux.HandleFunc("POST /fixture/release", release)
	mux.HandleFunc("GET /v1/models", catalogue)
	mux.HandleFunc("GET /v1/models/{id}", catalogue)
	mux.HandleFunc("POST /v1/images/generations", func(w http.ResponseWriter, r *http.Request) {
		images(w, r, "image_generation", samples)
	})
	mux.HandleFunc("POST /v1/images/edits", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
			upscaleImage(w, r)
			return
		}
		images(w, r, "image_edit", samples)
	})
	mux.HandleFunc("POST /v1/images/mask", mask)
	mux.HandleFunc("POST /v1/videos", videos.start)
	mux.HandleFunc("GET /v1/videos", videos.list)
	mux.HandleFunc("GET /v1/videos/{id}", videos.status)
	mux.HandleFunc("GET /v1/videos/{id}/content", videos.content)
	mux.HandleFunc("DELETE /v1/videos/{id}", videos.cancel)
	mux.HandleFunc("POST /v1/audio/speech", speech)
	mux.HandleFunc("GET /v1/audio/voices", voices)
	mux.HandleFunc("GET /v1/loras", adapters.list)
	mux.HandleFunc("POST /v1/loras/validate", adapters.validate)
	mux.HandleFunc("POST /v1/load_lora_adapter", func(w http.ResponseWriter, r *http.Request) {
		adapters.change(w, r, true)
	})
	mux.HandleFunc("POST /v1/unload_lora_adapter", func(w http.ResponseWriter, r *http.Request) {
		adapters.change(w, r, false)
	})
	mux.HandleFunc("GET /admin/fleet", fleet.status)
	mux.HandleFunc("POST /admin/models/{name}/{action}", fleet.action)
	mux.HandleFunc("POST /admin/reload", fleet.reload(false))
	mux.HandleFunc("POST /admin/reload/check", fleet.reload(true))
	mux.HandleFunc("POST /v1/chat/completions/input_tokens", inputTokens)
	mux.HandleFunc("POST /v1/chat/completions", fleet.admit(func(w http.ResponseWriter, r *http.Request) { chat(w, r, chatLoad) }))
	mux.HandleFunc("POST /v1/embeddings", fleet.admit(embeddings))
	return mux
}

type card struct {
	ID     string `json:"id"`
	Object string `json:"object"`
	State  string `json:"state"`
	// Created is when the model opened, which only an open model's card says.
	Created      int64          `json:"created,omitempty"`
	Capabilities map[string]any `json:"capabilities,omitempty"`
	// MaxModelLen is a text model's context in tokens, as Radiance's cold and resident cards say.
	MaxModelLen int      `json:"max_model_len,omitempty"`
	Virtual     bool     `json:"virtual,omitempty"`
	Pool        []string `json:"pool,omitempty"`
	RoutesTo    string   `json:"routes_to,omitempty"`
	// Metadata is the fleet file's own keys for the model, as Radiance passes them through.
	Metadata map[string]any `json:"metadata,omitempty"`
	// RequestDefaults is what Radiance fills into a request that leaves a field out.
	RequestDefaults map[string]any `json:"request_defaults,omitempty"`
}

// The adapter bases ImageModel and ColdModel take, as their cards and adapters name them.
const imageBase, coldBase = "SDXL", "Flux"

var models = []card{
	{ID: ImageModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_generation": true, "image_edit": true, "image_max_batch": 16,
		"image_default_steps": 50, "image_default_size": "1024x1024", "image_recommended_steps": []int{10, 30}, "image_recommended_guidance": []float64{3, 8}, "max_lora_rank": imageLoRARank},
		Metadata: map[string]any{"family_name": "sdxl", "lora_base_models": []string{imageBase}}, RequestDefaults: map[string]any{"num_inference_steps": 20, "guidance_scale": 5.0}},
	{ID: VideoModel, Object: "model", State: "resident", Capabilities: map[string]any{"video_generation": true, "video_image_cond": true, "video_max_ref_images": 0, "video_max_text": 512, "video_samplers": []string{"euler", "res_multistep"}, "video_schedulers": []string{"normal", "simple", "beta", "beta_57"}, "video_audio_shift": 5,
		"video_default_size": "1344x768", "video_min_frames": 17, "video_max_frames": 161, "video_frame_step": 4, "video_fps_num": 16, "video_fps_den": 1}},
	{ID: FramesVideoModel, Object: "model", State: "resident", Capabilities: map[string]any{"video_generation": true, "video_image_cond": false, "video_keyframes": true, "video_max_ref_images": 2, "video_max_ref_videos": 1, "video_max_ref_audios": 1, "video_guide_audio": true, "video_max_text": 512,
		"video_min_frames": 9, "video_max_frames": 241, "video_frame_step": 8, "video_fps_num": 24000, "video_fps_den": 1001},
		Metadata: map[string]any{"brand": "LTX-2", "civitai": "https://civitai.com/models/101?modelVersionId=202", "family_name": "ltx2"}},
	{ID: ChatModel, Object: "model", State: "resident", Capabilities: map[string]any{"chat": true, "tools": true, "image": true}, MaxModelLen: ChatContext},
	{ID: EmbedModel, Object: "model", State: "resident", Capabilities: map[string]any{"embedding": true}},
	{ID: ColdModel, Object: "model", State: "cold", Capabilities: map[string]any{"image_generation": true, "max_lora_rank": coldLoRARank}, Metadata: map[string]any{"lora_base_models": []string{coldBase}, "speed": "fast"}},
	{ID: InpaintModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_generation": true, "image_edit": true, "image_edit_mask": true, "image_negative_prompt": true,
		"image_edit_strength": true, "image_edit_mask_feather": true, "image_edit_mask_crop": true,
		"image_max_ref_images": 2, "image_max_output_pixels": 256 * 256, "image_size_multiple": 16, "image_transparent": true}},
	// Radiance writes a pool's widest reference limit as a float.
	{ID: PoolModel, Object: "model", State: "resident", Virtual: true, Pool: []string{PoolOneCard, PoolRefs, PoolFast}, RoutesTo: PoolOneCard,
		Capabilities: map[string]any{"image_generation": true, "image_edit": true, "image_max_ref_images": json.Number("8.0")}},
	{ID: PoolOneCard, Object: "model", State: "resident", Capabilities: map[string]any{"image_generation": true, "image_edit": true, "image_max_ref_images": poolOneCardReferences}},
	{ID: PoolFast, Object: "model", State: "cold", Capabilities: map[string]any{"image_generation": true, "image_edit": true, "image_max_ref_images": poolOneCardReferences}},
	{ID: PoolRefs, Object: "model", State: "cold", Capabilities: map[string]any{"image_generation": true, "image_edit": true, "image_max_ref_images": 8}},
}

var opened = time.Now().Unix()

func modelCatalogue(w http.ResponseWriter, r *http.Request, chatLoad *loader) {
	cards := slices.Concat(models, restorationCards, audioCards, maskCards)
	for i := range cards {
		if cards[i].ID == ChatModel && chatLoad != nil {
			cards[i].State = chatLoad.current()
		}
		if cards[i].State == "resident" {
			cards[i].Created = opened
		}
	}
	id := r.PathValue("id")
	if id == "" {
		// Radiance lists each chat model's chat/ alias beside it, as a card naming its parent.
		data := []any{}
		for _, card := range cards {
			data = append(data, card)
		}
		data = append(data, map[string]any{"id": "chat/" + ChatModel, "object": "model", "state": "resident", "parent": ChatModel})
		respond(w, http.StatusOK, map[string]any{"object": "list", "data": data})
		return
	}
	for _, model := range cards {
		if model.ID == id {
			respond(w, http.StatusOK, model)
			return
		}
	}
	problem(w, http.StatusNotFound, "unknown model")
}

type loader struct {
	load, keepalive time.Duration
	once            sync.Once
	open            chan struct{}
	mu              sync.Mutex
	state           string
}

func (l *loader) current() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.state
}

func (l *loader) set(state string) {
	l.mu.Lock()
	l.state = state
	l.mu.Unlock()
}

// wait starts the load once and returns when the model is open, calling keepalive meanwhile.
func (l *loader) wait(r *http.Request, keepalive func() error) error {
	l.once.Do(func() {
		l.set("loading")
		time.AfterFunc(l.load, func() {
			l.set("resident")
			close(l.open)
		})
	})
	tick := time.NewTicker(l.keepalive)
	defer tick.Stop()
	for {
		select {
		case <-l.open:
			return nil
		case <-r.Context().Done():
			return r.Context().Err()
		case <-tick.C:
			if err := keepalive(); err != nil {
				return err
			}
		}
	}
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
	mu      sync.Mutex
	next    int
	jobs    map[string]video
	samples fs.FS
}
