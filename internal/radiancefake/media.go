package radiancefake

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"io/fs"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type picture struct {
	Type   string  `json:"type,omitempty"`
	Data   string  `json:"b64_json"`
	Format string  `json:"output_format"`
	Size   string  `json:"size"`
	Index  int     `json:"index"`
	Step   int     `json:"partial_image_index,omitempty"`
	Seed   *uint64 `json:"seed,omitempty"`
	Model  string  `json:"model"`
}

func images(w http.ResponseWriter, r *http.Request, kind string, samples fs.FS) {
	var input struct {
		Model    string `json:"model"`
		N        int    `json:"n"`
		Stream   bool   `json:"stream"`
		Partials int    `json:"partial_images"`
		Seed     uint64 `json:"seed"`
		Prompt   string `json:"prompt"`
		Images   []struct {
			URL string `json:"image_url"`
		} `json:"images"`
		Mask *struct {
			URL string `json:"image_url"`
		} `json:"mask"`
	}
	input.N = 1
	if !decode(w, r, &input) {
		return
	}
	if input.Mask != nil {
		if message := checkMask(kind, input.Mask.URL, input.Images); message != "" {
			problem(w, http.StatusBadRequest, message)
			return
		}
	}
	if !slices.Contains([]string{ImageModel, InpaintModel, PoolModel, PoolOneCard, PoolRefs, PoolFast}, input.Model) {
		problem(w, http.StatusNotFound, "unknown image model")
		return
	}
	// Radiance routes a pool's request to a member whose card fits it, and refuses one a named
	// member doesn't fit.
	served := input.Model
	if input.Model == PoolModel {
		served = PoolOneCard
		if len(input.Images) > poolOneCardReferences {
			served = PoolRefs
		}
	}
	if (served == PoolOneCard || served == PoolFast) && len(input.Images) > poolOneCardReferences {
		problem(w, http.StatusBadRequest, "fixture pool member takes at most 3 references")
		return
	}
	if input.N < 1 || input.N > 16 || input.Partials < 0 || input.Partials > 8 {
		problem(w, http.StatusBadRequest, "fixture accepts 1–16 images and up to 8 partial images")
		return
	}
	// A model that fails to load refuses a request outside a stream as Radiance does.
	switch input.Prompt {
	case "fixture:unsupported":
		respond(w, http.StatusInternalServerError, map[string]any{"error": map[string]string{"message": "fixture cannot run here", "type": "server_error", "code": "unsupported"}})
		return
	}
	if input.Prompt == "fixture:fail" {
		problem(w, http.StatusBadRequest, "fixture image generation failed")
		return
	}
	// "fixture:slow <text>" answers a few seconds later, so a test can see the run while it runs.
	if strings.HasPrefix(input.Prompt, "fixture:slow ") {
		select {
		case <-time.After(4 * time.Second):
		case <-r.Context().Done():
			return
		}
	}
	// "fixture:wait <text>" answers once a test posts the prompt to /fixture/release.
	if strings.HasPrefix(input.Prompt, "fixture:wait ") {
		released, _ := waiting.LoadOrStore(input.Prompt, make(chan struct{}, 1))
		select {
		case <-released.(chan struct{}):
		case <-time.After(30 * time.Second):
		case <-r.Context().Done():
			return
		}
	}
	if input.Stream {
		w.Header().Set("Content-Type", "text/event-stream")
		// A stream that ends in a load failure ends with the refusal's error body.
		switch input.Prompt {
		case "fixture:load-timeout":
			_ = event(w, "", map[string]any{"error": map[string]string{"message": "fixture did not open within the load timeout", "type": "server_error", "code": "load_timeout"}})
			return
		case "fixture:weights-unavailable":
			_ = event(w, "", map[string]any{"error": map[string]string{"message": "fixture weights are missing", "type": "server_error", "code": "weights_unavailable"}})
			return
		case "fixture:refused-in-stream":
			_ = event(w, "error", map[string]any{"type": "error", "error": map[string]string{"message": "fixture refused the steps", "type": "invalid_request_error"}})
			return
		}
	}
	// A finished image: the fixture's, or a sample picture.
	shown := func() (data, format, size string) {
		if file := sample(samples, input.Prompt, ".jpg"); file != nil {
			if config, _, err := image.DecodeConfig(bytes.NewReader(file)); err == nil {
				return base64.StdEncoding.EncodeToString(file), "jpeg", fmt.Sprintf("%dx%d", config.Width, config.Height)
			}
		}
		return imageData, "png", "64x48"
	}
	// Radiance renders a request's images as one batch: each preview step sends every image's
	// preview, then every image completes.
	if input.Stream {
		for step := 1; step <= input.Partials; step++ {
			for index := range input.N {
				preview := picture{Type: kind + ".partial_image", Data: imageData, Format: "png", Size: "64x48", Index: index, Step: step, Model: served}
				if err := event(w, preview.Type, preview); err != nil {
					return
				}
			}
			timer := time.NewTimer(5 * time.Millisecond)
			select {
			case <-timer.C:
			case <-r.Context().Done():
				timer.Stop()
				return
			}
		}
	}
	output := make([]picture, 0, input.N)
	for index := range input.N {
		data, format, size := shown()
		final := picture{Data: data, Format: format, Size: size, Index: index, Model: served}
		if input.Stream {
			final.Type = kind + ".completed"
		}
		seed := input.Seed + uint64(index)
		final.Seed = &seed
		if input.Stream {
			if err := event(w, final.Type, final); err != nil {
				return
			}
		} else {
			output = append(output, final)
		}
	}
	if input.Stream {
		done(w)
	} else {
		respond(w, http.StatusOK, map[string]any{"data": output})
	}
}

// checkMask refuses a mask as Radiance does: outside an edit, or not a picture the first
// picture's size.
func checkMask(kind, mask string, pictures []struct {
	URL string `json:"image_url"`
}) string {
	if kind != "image_edit" || len(pictures) == 0 {
		return "pictures go to /v1/images/edits"
	}
	size := func(url string) (image.Point, bool) {
		_, data, ok := strings.Cut(url, ";base64,")
		decoded, err := base64.StdEncoding.DecodeString(data)
		if !ok || err != nil {
			return image.Point{}, false
		}
		config, _, err := image.DecodeConfig(bytes.NewReader(decoded))
		return image.Pt(config.Width, config.Height), err == nil
	}
	maskSize, ok := size(mask)
	if !ok {
		return "the mask is a data: URL, or an object with an image_url"
	}
	if first, _ := size(pictures[0].URL); maskSize != first {
		return "the mask must be the first picture's size"
	}
	return ""
}

type video struct {
	ID       string            `json:"id"`
	Object   string            `json:"object"`
	Model    string            `json:"model"`
	Status   string            `json:"status"`
	Progress int               `json:"progress"`
	Done     int               `json:"steps_done"`
	Total    int               `json:"steps_total"`
	Phase    string            `json:"phase,omitempty"`
	Seconds  string            `json:"seconds"`
	Size     string            `json:"size"`
	Seed     uint64            `json:"seed"`
	Error    map[string]string `json:"error,omitempty"`
	order    int
	fail     bool
	// content is the sample clip its prompt named, else the fixture's.
	content []byte
}

// start takes a video request, or an upscaler's clip upscale, as JSON or as a multipart form,
// refusing references as Radiance does: input_reference on a model that reads file parts,
// keyframes and reference images on one that does not, and reference images without task ref2va
// or with keyframes.
func (v *videoJobs) start(w http.ResponseWriter, r *http.Request) {
	fields := map[string]any{}
	parts := map[string]bool{}
	if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data") {
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			problem(w, http.StatusBadRequest, "expected a multipart form")
			return
		}
		for name, values := range r.MultipartForm.Value {
			fields[name] = values[0]
		}
		for name := range r.MultipartForm.File {
			parts[name] = true
		}
	} else if !decode(w, r, &fields) {
		return
	}
	model, _ := fields["model"].(string)
	prompt, _ := fields["prompt"].(string)
	seed, _ := strconv.ParseUint(fmt.Sprint(fields["seed"]), 10, 64)
	frames, references := parts["first_frame"] || parts["last_frame"], parts["ref_image_1"] || parts["ref_video_1"] || parts["ref_audio_1"]
	size := "32x18"
	capabilities, upscaler := restoration(model)
	var refused string
	if upscaler {
		size, refused = upscaleVideo(capabilities, fields, parts)
	} else {
		_, _, refused = Canvas(fields)
	}
	switch {
	case refused == "" && !validPriority(fields["priority"]):
		problem(w, http.StatusBadRequest, "expected an integer priority")
	case refused != "":
		problem(w, http.StatusBadRequest, refused)
	case !upscaler && model != VideoModel && model != FramesVideoModel:
		problem(w, http.StatusNotFound, "unknown video model")
	case model == FramesVideoModel && (fields["input_reference"] != nil || parts["input_reference"]):
		problem(w, http.StatusBadRequest, "this server reads reference media as ref_image_N file parts")
	case model == VideoModel && len(parts) > 0 && !parts["input_reference"]:
		problem(w, http.StatusBadRequest, "this model has no video encoder, so it cannot pin a keyframe")
	case references && fields["task"] != "ref2va":
		problem(w, http.StatusBadRequest, "reference files are given: send them with task ref2va, or send none")
	case references && frames:
		problem(w, http.StatusBadRequest, "give first_frame/last_frame or the ref_* parts, not both")
	default:
		v.mu.Lock()
		v.next++
		job := video{
			ID:     fmt.Sprintf("video_fixture_%d", v.next),
			Object: "video", Model: model, Status: "queued", Seconds: "1",
			Size: size, Seed: seed, order: v.next, fail: prompt == "fixture:fail",
			content: mp4,
		}
		if !upscaler {
			if clip := sample(v.samples, prompt, ".mp4"); clip != nil {
				job.content = clip
				if w, h, sec := mp4Meta(clip); w > 0 && h > 0 {
					job.Size = fmt.Sprintf("%dx%d", w, h)
					if sec > 0 {
						job.Seconds = strconv.Itoa(sec)
					}
				}
			}
		}
		v.jobs[job.ID] = job
		v.mu.Unlock()
		respond(w, http.StatusOK, job)
	}
}

// The sizes of the fake's video models, as Radiance's current ones: sides in steps of canvasStep, at
// most canvasArea pixels and 4:1, from canvasEdge on the short side when a target names none.
const (
	canvasStep = 32
	canvasEdge = 768
	canvasArea = 1344 * canvasEdge
)

// Canvas is the size of the clip a video request asks for by its size, or by its target's aspect_ratio
// and short_edge, and why Radiance would refuse it. The clip served stays the fixture's own.
func Canvas(fields map[string]any) (width, height int, refused string) {
	target, _ := fields["target"].(map[string]any)
	if text, ok := fields["target"].(string); ok && json.Unmarshal([]byte(text), &target) != nil {
		return 0, 0, "target: expected an object"
	}
	aspect, shaped := target["aspect_ratio"]
	edge, edged := target["short_edge"]
	if size, sized := fields["size"]; sized {
		if n, _ := fmt.Sscanf(fmt.Sprint(size), "%dx%d", &width, &height); n != 2 || width <= 0 || height <= 0 {
			return 0, 0, "size: expected WIDTHxHEIGHT"
		}
		if shaped || edged {
			return 0, 0, "size: give size or target's aspect_ratio and short_edge, not both"
		}
		if width%canvasStep != 0 || height%canvasStep != 0 || width*height > canvasArea || max(width, height) > 4*min(width, height) {
			return 0, 0, fmt.Sprintf("size: %dx%d is not a size this model makes", width, height)
		}
		return width, height, ""
	}
	w, h, short := 1344.0, 768.0, float64(canvasEdge)
	if shaped {
		if n, _ := fmt.Sscanf(fmt.Sprint(aspect), "%g:%g", &w, &h); n != 2 || w <= 0 || h <= 0 {
			return 0, 0, "target: aspect_ratio must be w:h (16:9) or auto"
		}
	}
	if edged {
		var whole bool
		if short, whole = edge.(float64); !whole || short < 1 || short != math.Floor(short) {
			return 0, 0, "target: short_edge must be a positive whole number of pixels"
		}
	}
	if max(w, h) > 4*min(w, h) {
		return 0, 0, "target: the aspect ratio may be at most 4:1 either way"
	}
	scale := short / min(w, h)
	if area := w * h * scale * scale; area > canvasArea {
		scale *= math.Sqrt(canvasArea / area)
	}
	side := func(v float64) int { return max(canvasStep, int(math.RoundToEven(v*scale/canvasStep))*canvasStep) }
	return side(w), side(h), ""
}

func (v *videoJobs) list(w http.ResponseWriter, _ *http.Request) {
	v.mu.Lock()
	jobs := make([]video, 0, len(v.jobs))
	for _, job := range v.jobs {
		jobs = append(jobs, job)
	}
	v.mu.Unlock()
	slices.SortFunc(jobs, func(a, b video) int { return cmp.Compare(b.order, a.order) })
	respond(w, http.StatusOK, map[string]any{"object": "list", "data": jobs})
}

func (v *videoJobs) status(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	v.mu.Lock()
	job, found := v.jobs[id]
	if found {
		switch job.Status {
		case "queued":
			job.Status, job.Progress, job.Done, job.Total, job.Phase = "in_progress", 50, 1, 4, "sampling"
		case "in_progress":
			switch {
			case job.fail:
				job.Status, job.Phase = "failed", ""
				job.Error = map[string]string{"message": "fixture video generation failed"}
			case job.Phase == "sampling":
				// Every step done, Radiance writes the MP4.
				job.Progress, job.Done, job.Phase = 100, 4, "encoding"
			default:
				job.Status, job.Phase = "completed", ""
			}
		}
		v.jobs[id] = job
	}
	v.mu.Unlock()
	if !found {
		problem(w, http.StatusNotFound, "unknown video")
		return
	}
	respond(w, http.StatusOK, job)
}

func (v *videoJobs) content(w http.ResponseWriter, r *http.Request) {
	v.mu.Lock()
	job, found := v.jobs[r.PathValue("id")]
	v.mu.Unlock()
	if !found {
		problem(w, http.StatusNotFound, "unknown video")
		return
	}
	if job.Status != "completed" {
		problem(w, http.StatusConflict, "fixture video is not completed")
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	http.ServeContent(w, r, "fixture.mp4", time.Time{}, bytes.NewReader(job.content))
}

func (v *videoJobs) cancel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	v.mu.Lock()
	_, found := v.jobs[id]
	delete(v.jobs, id)
	v.mu.Unlock()
	if !found {
		problem(w, http.StatusNotFound, "unknown video")
		return
	}
	respond(w, http.StatusOK, map[string]any{"id": id, "object": "video.deleted", "deleted": true})
}

// waiting holds a channel for each prompt waiting on its release, or released before it arrived.
var waiting sync.Map

func release(w http.ResponseWriter, r *http.Request) {
	prompt, err := io.ReadAll(r.Body)
	if err != nil {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	released, _ := waiting.LoadOrStore(string(prompt), make(chan struct{}, 1))
	select {
	case released.(chan struct{}) <- struct{}{}:
	default:
	}
	w.WriteHeader(http.StatusNoContent)
}

// mp4Meta reads video dimensions and whole-second duration from an MP4's moov/mvhd and trak/tkhd boxes.
func mp4Meta(data []byte) (width, height, seconds int) {
	var walk func([]byte)
	walk = func(b []byte) {
		for len(b) >= 8 {
			size := int(binary.BigEndian.Uint32(b[0:4]))
			kind := string(b[4:8])
			head := 8
			if size == 1 {
				if len(b) < 16 {
					return
				}
				size = int(binary.BigEndian.Uint64(b[8:16]))
				head = 16
			} else if size == 0 {
				size = len(b)
			}
			if size < head || size > len(b) {
				return
			}
			payload := b[head:size]
			switch kind {
			case "moov", "trak":
				walk(payload)
			case "mvhd":
				if len(payload) >= 20 && payload[0] == 0 {
					scale := binary.BigEndian.Uint32(payload[12:16])
					dur := binary.BigEndian.Uint32(payload[16:20])
					if scale > 0 {
						seconds = max(1, int(math.Round(float64(dur)/float64(scale))))
					}
				} else if len(payload) >= 32 && payload[0] == 1 {
					scale := binary.BigEndian.Uint32(payload[20:24])
					dur := binary.BigEndian.Uint64(payload[24:32])
					if scale > 0 {
						seconds = max(1, int(math.Round(float64(dur)/float64(scale))))
					}
				}
			case "tkhd":
				var off int
				switch {
				case len(payload) >= 84 && payload[0] == 0:
					off = 76
				case len(payload) >= 96 && payload[0] == 1:
					off = 88
				}
				if off > 0 {
					w := int(binary.BigEndian.Uint32(payload[off:off+4]) >> 16)
					h := int(binary.BigEndian.Uint32(payload[off+4:off+8]) >> 16)
					if w > 0 && h > 0 {
						width, height = w, h
					}
				}
			}
			b = b[size:]
		}
	}
	walk(data)
	return width, height, seconds
}
