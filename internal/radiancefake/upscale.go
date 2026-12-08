package radiancefake

import (
	"bytes"
	"fmt"
	"image"
	pngcodec "image/png"
	"net/http"
	"slices"
	"sync"
)

const (
	// RestorationModel upscales images only, like Kandinsky ImageSR.
	RestorationModel = "fixture-imagesr"
	// VideoRestorationModel also upscales clips, like SeedVR2, and makes at most 2048×2048.
	VideoRestorationModel = "fixture-seedvr2"
)

var restorationCards = []card{
	{ID: RestorationModel, Object: "model", State: "resident", Capabilities: map[string]any{"restoration": map[string]any{
		"media_types": []string{"image/png", "image/jpeg", "image/webp"}, "scales": []int{1, 2, 4}, "max_output_pixels": 16 << 20}}},
	{ID: VideoRestorationModel, Object: "model", State: "resident", Capabilities: map[string]any{"restoration": map[string]any{
		"media_types": []string{"image/png", "image/jpeg", "image/webp", "video/mp4", "video/quicktime"}, "scales": []int{1, 2, 4},
		"max_output_pixels": 2048 * 2048, "video": map[string]any{"max_frames": 121, "max_output_side": 2048, "size_multiple": 16,
			"constant_frame_rate": true, "audio": true, "audio_codec": "aac-lc"}}}},
}

type upscale struct {
	id            string
	width, height int
	polls         int
	cancelled     bool
}

// status follows a job's polls: in progress at the first, completed from the second.
func (u *upscale) status() string {
	switch {
	case u.cancelled:
		return "cancelled"
	case u.polls >= 2:
		return "completed"
	case u.polls == 1:
		return "in_progress"
	}
	return "queued"
}

func (u *upscale) json() map[string]any {
	progress := map[string]int{"in_progress": 50, "completed": 100}[u.status()]
	return map[string]any{"id": u.id, "object": "upscale", "status": u.status(), "progress": progress, "width": u.width, "height": u.height}
}

// upscaleJobs serves /v1/upscales as Radiance does for a restoration model: one job at a time,
// refusing another with 429, and a size at the source's aspect ratio within four times it.
type upscaleJobs struct {
	mu   sync.Mutex
	jobs map[string]*upscale
	next int
}

func (u *upscaleJobs) start(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		problem(w, http.StatusBadRequest, "expected a multipart form")
		return
	}
	switch model := r.FormValue("model"); {
	case model == RestorationModel || model == VideoRestorationModel:
	case slices.ContainsFunc(models, func(c card) bool { return c.ID == model }):
		problem(w, http.StatusNotImplemented, "this model cannot restore images")
		return
	default:
		problem(w, http.StatusNotFound, "no such restoration model")
		return
	}
	file, _, err := r.FormFile("source")
	if err != nil {
		problem(w, http.StatusBadRequest, "expected PNG, JPEG or WebP")
		return
	}
	defer file.Close()
	source, _, err := image.DecodeConfig(file)
	if err != nil {
		problem(w, http.StatusBadRequest, "expected PNG, JPEG or WebP")
		return
	}
	var width, height int
	if _, err := fmt.Sscanf(r.FormValue("size"), "%dx%d", &width, &height); err != nil || width <= 0 || height <= 0 {
		problem(w, http.StatusBadRequest, "expected WIDTHxHEIGHT within the pixel limit")
		return
	}
	if 2*abs(width*source.Height-height*source.Width) > source.Width+source.Height {
		problem(w, http.StatusBadRequest, "the target must keep the source's aspect ratio")
		return
	}
	if width > 4*source.Width || height > 4*source.Height {
		problem(w, http.StatusBadRequest, "the target exceeds four times the source")
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	for _, job := range u.jobs {
		if status := job.status(); status != "completed" && status != "cancelled" {
			respond(w, http.StatusTooManyRequests, map[string]any{"error": map[string]string{
				"message": "the restoration model is busy", "type": "server_overloaded"}})
			return
		}
	}
	u.next++
	job := &upscale{id: fmt.Sprintf("upscale_%d", u.next), width: width, height: height}
	u.jobs[job.id] = job
	respond(w, http.StatusAccepted, job.json())
}

func (u *upscaleJobs) find(w http.ResponseWriter, r *http.Request) *upscale {
	job := u.jobs[r.PathValue("id")]
	if job == nil {
		problem(w, http.StatusNotFound, "no such upscale")
	}
	return job
}

func (u *upscaleJobs) status(w http.ResponseWriter, r *http.Request) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if job := u.find(w, r); job != nil {
		job.polls++
		respond(w, http.StatusOK, job.json())
	}
}

func (u *upscaleJobs) content(w http.ResponseWriter, r *http.Request) {
	u.mu.Lock()
	defer u.mu.Unlock()
	job := u.find(w, r)
	if job == nil {
		return
	}
	if job.status() != "completed" {
		problem(w, http.StatusConflict, "the upscale has no completed content")
		return
	}
	var result bytes.Buffer
	if err := pngcodec.Encode(&result, image.NewGray(image.Rect(0, 0, job.width, job.height))); err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.Header().Set("Content-Type", "image/png")
	_, _ = w.Write(result.Bytes())
}

// remove cancels a running job or discards a finished one.
func (u *upscaleJobs) remove(w http.ResponseWriter, r *http.Request) {
	u.mu.Lock()
	defer u.mu.Unlock()
	job := u.find(w, r)
	if job == nil {
		return
	}
	if status := job.status(); status == "completed" || status == "cancelled" {
		delete(u.jobs, job.id)
		respond(w, http.StatusOK, map[string]any{"id": job.id, "object": "upscale", "deleted": true})
		return
	}
	job.cancelled = true
	respond(w, http.StatusAccepted, job.json())
}

func abs(v int) int { return max(v, -v) }
