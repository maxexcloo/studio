package radiancefake

import (
	"bytes"
	"image"
	pngcodec "image/png"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"sync"
)

// UpscaleToken is the worker token the fixture upscale sidecar takes.
const UpscaleToken = "fixture-worker-token"

var seedVR2Weights = []string{"seedvr2_ema_3b_fp8_e4m3fn.safetensors", "ema_vae_fp16.safetensors"}

var upscaleJobID = regexp.MustCompile(`^[0-9a-f-]{36}$`)

// upscales serves Studio's upscale sidecar as it runs beside Radiance: one engine per path prefix,
// one job at a time, finished as soon as it is sent.
type upscales struct {
	mu      sync.Mutex
	engine  string
	results map[string][]byte
}

func serveUpscale(mux *http.ServeMux, engine string) {
	u := &upscales{engine: engine, results: map[string][]byte{}}
	route := "/" + engine + "/studio/worker/upscale"
	mux.HandleFunc("GET "+route, u.authorised(u.inventory))
	mux.HandleFunc("PUT "+route+"/{id}", u.authorised(u.submit))
	mux.HandleFunc("GET "+route+"/{id}", u.authorised(u.status))
	mux.HandleFunc("DELETE "+route+"/{id}", u.authorised(u.stop))
}

func (u *upscales) authorised(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Studio-Worker-Token") != UpscaleToken {
			http.Error(w, "403: Forbidden", http.StatusForbidden)
			return
		}
		next(w, r)
	}
}

func (u *upscales) inventory(w http.ResponseWriter, _ *http.Request) {
	if u.engine == "seedvr2" {
		respond(w, http.StatusOK, map[string]any{"engine": u.engine, "weights": seedVR2Weights})
		return
	}
	respond(w, http.StatusOK, map[string]any{"engine": u.engine, "ready": true})
}

// submit checks the settings as the sidecar does and makes a blank PNG of the planned size.
func (u *upscales) submit(w http.ResponseWriter, r *http.Request) {
	id, query := r.PathValue("id"), r.URL.Query()
	if !upscaleJobID.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	settings := map[string]int{}
	for _, field := range []string{"resolution", "maxResolution", "blocksToSwap", "tileSize", "seed", "target"} {
		value, err := strconv.Atoi(query.Get(field))
		if err != nil {
			http.Error(w, "Invalid upscale settings.", http.StatusBadRequest)
			return
		}
		settings[field] = value
	}
	preScale, err := strconv.ParseFloat(query.Get("preScale"), 64)
	if query.Get("extension") != ".png" || err != nil || preScale <= 0 || preScale > 1 || !query.Has("model") ||
		u.engine == "seedvr2" && !slices.Contains(seedVR2Weights, query.Get("model")) {
		http.Error(w, "Invalid upscale settings.", http.StatusBadRequest)
		return
	}
	source, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<20))
	config, format, decodeErr := image.DecodeConfig(bytes.NewReader(source))
	if err != nil || decodeErr != nil || format != "png" {
		http.Error(w, "The upscale source is not a PNG.", http.StatusBadRequest)
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if _, ok := u.results[id]; ok {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	width, height := settings["maxResolution"], settings["resolution"]
	if config.Width < config.Height {
		width, height = height, width
	}
	var result bytes.Buffer
	if err := pngcodec.Encode(&result, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	u.results[id] = result.Bytes()
	w.WriteHeader(http.StatusAccepted)
}

func (u *upscales) status(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	u.mu.Lock()
	result, ok := u.results[id]
	u.mu.Unlock()
	switch {
	case !ok:
		http.NotFound(w, r)
	case r.URL.Query().Get("result") != "":
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(result)
	default:
		respond(w, http.StatusOK, map[string]string{"status": "done"})
	}
}

// stop discards a finished job; the fixture has no running ones to cancel.
func (u *upscales) stop(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("discard") != "" {
		u.mu.Lock()
		delete(u.results, r.PathValue("id"))
		u.mu.Unlock()
	}
	w.WriteHeader(http.StatusNoContent)
}
