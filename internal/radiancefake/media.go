package radiancefake

import (
	"bytes"
	"cmp"
	"fmt"
	"net/http"
	"slices"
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
}

func images(w http.ResponseWriter, r *http.Request, kind string) {
	var input struct {
		Model    string `json:"model"`
		N        int    `json:"n"`
		Stream   bool   `json:"stream"`
		Partials int    `json:"partial_images"`
		Seed     uint64 `json:"seed"`
		Prompt   string `json:"prompt"`
	}
	input.N = 1
	if !decode(w, r, &input) {
		return
	}
	if input.Model != ImageModel {
		problem(w, http.StatusNotFound, "unknown image model")
		return
	}
	if input.N < 1 || input.N > 16 || input.Partials < 0 || input.Partials > 8 {
		problem(w, http.StatusBadRequest, "fixture accepts 1–16 images and up to 8 partial images")
		return
	}
	if input.Prompt == "fixture:fail" {
		problem(w, http.StatusBadRequest, "fixture image generation failed")
		return
	}
	if input.Stream {
		w.Header().Set("Content-Type", "text/event-stream")
	}
	output := make([]picture, 0, input.N)
	for index := range input.N {
		final := picture{Data: imageData, Format: "png", Size: "64x48", Index: index}
		if input.Stream {
			preview := final
			preview.Type = kind + ".partial_image"
			for step := 1; step <= input.Partials; step++ {
				preview.Step = step
				if err := event(w, preview.Type, preview); err != nil {
					return
				}
				timer := time.NewTimer(25 * time.Millisecond)
				select {
				case <-timer.C:
				case <-r.Context().Done():
					timer.Stop()
					return
				}
			}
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

type video struct {
	ID       string            `json:"id"`
	Object   string            `json:"object"`
	Model    string            `json:"model"`
	Status   string            `json:"status"`
	Progress int               `json:"progress"`
	Seconds  string            `json:"seconds"`
	Size     string            `json:"size"`
	Seed     uint64            `json:"seed"`
	Error    map[string]string `json:"error,omitempty"`
	order    int
	fail     bool
}

func (v *videoJobs) start(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Model  string `json:"model"`
		Prompt string `json:"prompt"`
		Seed   uint64 `json:"seed"`
	}
	if !decode(w, r, &input) {
		return
	}
	if input.Model != VideoModel {
		problem(w, http.StatusNotFound, "unknown video model")
		return
	}
	v.mu.Lock()
	v.next++
	job := video{
		ID:     fmt.Sprintf("video_fixture_%d", v.next),
		Object: "video", Model: VideoModel, Status: "queued", Seconds: "1",
		Size: "32x18", Seed: input.Seed, order: v.next, fail: input.Prompt == "fixture:fail",
	}
	v.jobs[job.ID] = job
	v.mu.Unlock()
	respond(w, http.StatusOK, job)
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
			job.Status, job.Progress = "in_progress", 50
		case "in_progress":
			if job.fail {
				job.Status = "failed"
				job.Error = map[string]string{"message": "fixture video generation failed"}
			} else {
				job.Status, job.Progress = "completed", 100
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
	http.ServeContent(w, r, "fixture.mp4", time.Time{}, bytes.NewReader(mp4))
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
