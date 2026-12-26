package httpapi

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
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
		// Civitai is the model page of a fine-tune, from its card.
		Civitai string `json:"civitai,omitempty"`
		// LoRABases are the base models whose LoRAs it takes, from its card.
		LoRABases []string `json:"loraBases,omitempty"`
		// TwoWays says it runs both alone on both cards and beside text, so its Speed can be chosen.
		TwoWays bool `json:"twoWays,omitempty"`
		// Unreviewed says no administrator has reviewed its Library record, so choosers leave it out.
		Unreviewed bool `json:"unreviewed,omitempty"`
	}
	names, err := library.ModelNames(r.Context(), a.DB)
	if err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read the Library's models")
		return
	}
	cards, err := library.Capabilities(r.Context(), a.DB, models)
	if err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read the Library's models")
		return
	}
	unreviewed, err := a.DB.Unreviewed(r.Context(), "models")
	if err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read the Library's models")
		return
	}
	brands := radiance.Brands(models)
	entries := make([]entry, 0, len(models))
	for _, model := range models {
		if model.Member {
			continue
		}
		name := library.ModelName(model, names[model.ID])
		var familyName string
		if model.Metadata.FamilyName != "" {
			familyName = cmp.Or(brands[model.Metadata.FamilyName], radiance.ModelName(model.Metadata.FamilyName))
		}
		var loraBases []string
		if !model.NoLoRAs() {
			loraBases = model.Metadata.LoRABaseModels
		}
		entries = append(entries, entry{model.ID, name, model.State, cards[model.ID], model.Metadata.FamilyName, familyName, model.Metadata.Civitai, loraBases, a.Queue.TwoWays(model.ID), unreviewed[model.ID]})
	}
	plugin.JSON(w, http.StatusOK, map[string]any{"object": "list", "data": entries})
}

// modelTimes is how long each media model usually takes here, from Studio's own finished jobs.
func (a API) modelTimes(w http.ResponseWriter, r *http.Request, session auth.Session) {
	times, err := a.DB.TypicalTimes(r.Context())
	if err != nil {
		plugin.Problem(w, http.StatusInternalServerError, "Studio could not read model times")
		return
	}
	var restricted map[string]bool
	if !session.Account.Access.Features["uncensoredModels"] {
		restricted, err = a.DB.RestrictedModels(r.Context())
		if err != nil {
			plugin.Problem(w, http.StatusInternalServerError, "Studio could not read model times")
			return
		}
	}
	for model := range times {
		if !session.Account.AllowsModel(model) || restricted[model] {
			delete(times, model)
		}
	}
	plugin.JSON(w, http.StatusOK, times)
}

// jobInput reads a job submission: a kind, a provider (Radiance when blank), a model, a request by
// Studio's names, an optional parent, an optional Iterate trail and an optional run it shares with
// its title. A cloud model makes one image a request, so its count is how many times the job repeats.
func jobInput(w http.ResponseWriter, r *http.Request) (store.Job, int, bool) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	decoder := json.NewDecoder(r.Body)
	var input struct {
		Kind     string         `json:"kind"`
		Provider store.Provider `json:"provider,omitempty"`
		Model    string         `json:"model"`
		Request  store.JobInput `json:"request"`
		ParentID *int64         `json:"parentId"`
		// Action is what the job does to its parent, such as edit or animate.
		Action string `json:"action,omitempty"`
		// Trail is the Iterate trail the job adds a step to, kept as its origin reference.
		Trail string `json:"trail,omitempty"`
		// Run names what was submitted together, such as one step's variations, whose jobs share a set.
		Run string `json:"run,omitempty"`
		// Title names the run's set.
		Title string `json:"title,omitempty"`
	}
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&input)
	if err == nil {
		err = decoder.Decode(new(any))
	}
	input.Title = strings.TrimSpace(input.Title)
	speed, speedOK := store.SpeedOf(input.Request.Speed)
	input.Request.Speed = speed
	repeat := 1
	if count := input.Request.Count; count != nil && input.Kind == "image" && input.Provider == store.ProviderCloud {
		repeat, input.Request.Count = int(*count), nil
	}
	if !errors.Is(err, io.EOF) || !speedOK || repeat < 1 || repeat > store.MaxImageCount || strings.TrimSpace(input.Model) == "" ||
		!slices.Contains([]string{"audio", "image", "video", "upscale"}, input.Kind) || !slices.Contains([]store.Provider{"", store.ProviderRadiance, store.ProviderCloud}, input.Provider) ||
		!slices.Contains(store.Actions, input.Action) || input.Action != "" && input.ParentID == nil || len(input.Trail) > 64 || len(input.Run) > 64 ||
		len(input.Title) > store.MaxTitle || input.Title != "" && input.Run == "" {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			plugin.Problem(w, http.StatusRequestEntityTooLarge, "Job request exceeds 32 MiB")
			return store.Job{}, 0, false
		}
		plugin.Problem(w, http.StatusBadRequest, "Provide a job kind, model and request object, a parent for any action and a run for any title")
		return store.Job{}, 0, false
	}
	job := input.Request.Job(input.Kind, input.Provider)
	job.Model, job.ParentID, job.Action, job.OriginRef = input.Model, input.ParentID, input.Action, input.Trail
	job.Run, job.SetTitle = input.Run, input.Title
	return job, repeat, true
}

func (a API) createJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	job, repeat, ok := jobInput(w, r)
	if !ok {
		return
	}
	if err := a.Media.Extend(r.Context(), session.Account.ID, &job); errors.Is(err, media.ErrFrame) {
		plugin.Problem(w, http.StatusUnprocessableEntity, err.Error())
		return
	} else if !lookup(w, err) {
		return
	}
	// The jobs submitted together are one run; the first answers and the rest arrive as events.
	jobs := slices.Repeat([]store.Job{job}, repeat)
	if lookup(w, a.Queue.AdmitBatch(r.Context(), session.Account, jobs, nil)) {
		plugin.JSON(w, http.StatusAccepted, jobs[0])
	}
}

func (a API) listJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	query := r.URL.Query()
	if rawIDs := query["id"]; len(rawIDs) > 0 {
		if len(rawIDs) > 200 {
			plugin.Problem(w, http.StatusBadRequest, "Too many job IDs")
			return
		}
		ids := make([]int64, 0, len(rawIDs))
		for _, raw := range rawIDs {
			id, err := positive(raw)
			if err != nil {
				plugin.Problem(w, http.StatusBadRequest, "Invalid job ID")
				return
			}
			ids = append(ids, id)
		}
		jobs, err := a.DB.JobsByID(r.Context(), session.Account.ID, ids)
		if lookup(w, err) {
			page(w, jobs, len(jobs)+1, func(job store.Job) int64 { return job.ID })
		}
		return
	}
	before, limit, ok := pagination(w, r)
	if !ok {
		return
	}
	var statuses []string
	if raw := query.Get("status"); raw != "" {
		statuses = strings.Split(raw, ",")
		for _, status := range statuses {
			if !slices.Contains([]string{"queued", "running", "cancelling", "done", "failed", "cancelled"}, status) {
				plugin.Problem(w, http.StatusBadRequest, "Unknown job status")
				return
			}
		}
	}
	var group int64
	if raw := query.Get("group"); raw != "" {
		var err error
		if group, err = positive(raw); err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid job group")
			return
		}
	}
	jobs, err := a.DB.ListJobs(r.Context(), session.Account.ID, group, before, limit+1, statuses...)
	if lookup(w, err) {
		a.Queue.Annotate(r.Context(), jobs)
		page(w, jobs, limit, func(job store.Job) int64 { return job.ID })
	}
}

func (a API) job(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.DB.Job(r.Context(), session.Account.ID, n)
	// An administrator may read anyone's job, as Unfinished Items lists them.
	if errors.Is(err, sql.ErrNoRows) && session.Account.Role == store.Administrator {
		job, err = a.DB.AnyJob(r.Context(), session.Account.ID, n)
	}
	if lookup(w, err) {
		annotated := []store.Job{job}
		a.Queue.Annotate(r.Context(), annotated)
		plugin.JSON(w, http.StatusOK, annotated[0])
	}
}

// jobSettings answers what a job asked for, by Studio's names and with its mask, for Edit in
// Composer to restore.
func (a API) jobSettings(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.DB.JobRequest(r.Context(), session.Account.ID, n)
	if !lookup(w, err) {
		return
	}
	var request struct {
		Mask string `json:"mask"`
	}
	_ = json.Unmarshal(job.Request, &request)
	plugin.JSON(w, http.StatusOK, struct {
		Settings store.Settings `json:"settings"`
		Mask     string         `json:"mask,omitempty"`
	}{store.SettingsOf(job.Request, job.References, job.LoRATriggers), request.Mask})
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

// voices lists the library voices Radiance offers an audio model.
func (a API) voices(w http.ResponseWriter, r *http.Request, session auth.Session) {
	model := r.URL.Query().Get("model")
	if !lookup(w, a.DB.CheckModel(r.Context(), session.Account, model)) {
		return
	}
	voices, err := a.Radiance.Voices(r.Context(), model)
	if err != nil {
		plugin.Upstream(w, err)
		return
	}
	plugin.JSON(w, http.StatusOK, map[string][]string{"voices": voices})
}
