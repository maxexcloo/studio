package httpapi

import (
	"cmp"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) models(w http.ResponseWriter, r *http.Request, session auth.Session) {
	models, err := a.Radiance.Catalogue(r.Context(), a.DB, session.Account)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	type entry struct {
		ID string `json:"id"`
		// Name is the Library record's name for the model, else its ID read as words.
		Name string `json:"name"`
		// State is the model's place in Radiance's router: cold, loading, resident, closing,
		// failed or parked.
		State        string             `json:"state"`
		Capabilities queue.Capabilities `json:"capabilities"`
		Family       string             `json:"family,omitempty"`
		FamilyName   string             `json:"familyName,omitempty"`
	}
	// Some video models run without a lora-dir (FastH3), so a video model whose card doesn't say
	// takes LoRAs only where the Library has LoRAs for its family.
	families, names, guidance := map[string]bool{}, map[string]string{}, map[string]float64{}
	if families, err = library.LoRAFamilies(r.Context(), a.DB); err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read the Library's LoRAs")
		return
	}
	if names, err = library.ModelNames(r.Context(), a.DB); err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read the Library's models")
		return
	}
	if guidance, err = library.ModelGuidance(r.Context(), a.DB); err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read the Library's models")
		return
	}
	entries := make([]entry, 0, len(models))
	for _, model := range models {
		if model.Member {
			continue
		}
		capabilities := queue.ModelCapabilities(model).WithLibraryGuidance(model, guidance[model.ID])
		if capabilities.Kind == "video" && model.Capabilities.LoRAs == nil && !families[strings.ToLower(model.Family)] {
			capabilities.LoRAs = false
		}
		name := cmp.Or(model.Metadata.Name, names[model.ID], radiance.ModelName(model.ID))
		entries = append(entries, entry{model.ID, name, model.State, capabilities, model.Family, radiance.FamilyName(model.Family)})
	}
	plugin.JSON(w, http.StatusOK, map[string]any{"object": "list", "data": entries})
}

// jobInput reads a job submission: a kind, a provider (Radiance when blank), a model, a request object and an optional parent.
func jobInput(w http.ResponseWriter, r *http.Request) (store.Job, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	decoder := json.NewDecoder(r.Body)
	var input struct {
		Kind     string          `json:"kind"`
		Provider store.Provider  `json:"provider,omitempty"`
		Model    string          `json:"model"`
		Request  json.RawMessage `json:"request"`
		ParentID *int64          `json:"parentId"`
		// Action is what the job does to its parent, such as edit or animate.
		Action string `json:"action,omitempty"`
	}
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&input)
	if err == nil {
		err = decoder.Decode(new(any))
	}
	if !errors.Is(err, io.EOF) || strings.TrimSpace(input.Model) == "" || len(input.Request) == 0 || input.Request[0] != '{' ||
		!slices.Contains([]string{"image", "video", "upscale"}, input.Kind) || !slices.Contains([]store.Provider{"", store.ProviderRadiance, store.ProviderCloud}, input.Provider) ||
		!slices.Contains(store.Actions, input.Action) || input.Action != "" && input.ParentID == nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			plugin.Problem(w, http.StatusRequestEntityTooLarge, "Job request exceeds 32 MiB")
			return store.Job{}, false
		}
		plugin.Problem(w, http.StatusBadRequest, "Provide a job kind, model and request object, and a parent for any action")
		return store.Job{}, false
	}
	return store.Job{Kind: input.Kind, Provider: cmp.Or(input.Provider, store.ProviderRadiance), Model: input.Model, Request: input.Request, ParentID: input.ParentID, Action: input.Action}, true
}

func (a API) createJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	job, ok := jobInput(w, r)
	if !ok {
		return
	}
	job, err := a.Queue.Admit(r.Context(), session.Account, job)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusAccepted, job)
	}
}

func (a API) listJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	before, limit, ok := pagination(w, r)
	if !ok {
		return
	}
	var statuses []string
	if raw := r.URL.Query().Get("status"); raw != "" {
		statuses = strings.Split(raw, ",")
		for _, status := range statuses {
			if !slices.Contains([]string{"queued", "running", "cancelling", "done", "failed", "cancelled"}, status) {
				plugin.Problem(w, http.StatusBadRequest, "Unknown job status")
				return
			}
		}
	}
	var group int64
	if raw := r.URL.Query().Get("group"); raw != "" {
		var err error
		if group, err = positive(raw); err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid job group")
			return
		}
	}
	jobs, err := a.DB.ListJobs(r.Context(), session.Account.ID, group, before, limit+1, statuses...)
	for i := range jobs {
		a.Queue.Scheduled(&jobs[i])
	}
	if lookup(w, err) {
		page(w, jobs, limit, func(job store.Job) int64 { return job.ID })
	}
}

func (a API) job(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.DB.Job(r.Context(), session.Account.ID, n)
	a.Queue.Scheduled(&job)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, job)
	}
}

func (a API) cancelJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.Queue.Cancel(r.Context(), session.Account.ID, n)
	if errors.Is(err, queue.ErrFinishing) {
		plugin.Problem(w, http.StatusConflict, "Job results are being saved")
		return
	}
	if lookup(w, err) {
		plugin.JSON(w, http.StatusAccepted, job)
	}
}

func (a API) preview(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		plugin.Problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	preview, ok := a.Queue.Preview(session.Account.ID, n, index)
	if !ok {
		plugin.Problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	w.Header().Set("Content-Type", preview.MIME)
	w.Header().Set("Content-Length", strconv.Itoa(len(preview.Data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(preview.Data)
	}
}

func (a API) upscaleOptions(w http.ResponseWriter, r *http.Request, session auth.Session) {
	options, err := a.Queue.UpscaleOptions(r.Context(), session.Account)
	if lookup(w, err) {
		plugin.JSON(w, http.StatusOK, options)
	}
}
