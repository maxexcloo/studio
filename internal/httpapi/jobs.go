package httpapi

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type modelEntry struct {
	ID string `json:"id"`
	// Name is the Library record's name for the model, else its ID read as words.
	Name string `json:"name"`
	// State is the model's place in Radiance's router: cold, loading, resident, closing,
	// failed or parked.
	State        string         `json:"state"`
	Capabilities capability.Set `json:"capabilities"`
	Family       string         `json:"family,omitempty"`
	FamilyName   string         `json:"familyName,omitempty"`
	// Civitai is the model page of a fine-tune, from its card.
	Civitai string `json:"civitai,omitempty"`
	// LoRABases are the base models whose LoRAs it takes, from its card.
	LoRABases []string `json:"loraBases,omitempty"`
	// TwoWays says it runs both alone on both cards and beside text, so its Speed can be chosen.
	TwoWays bool `json:"twoWays,omitempty"`
	// Unreviewed says no administrator has reviewed its Library record, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
	// Disabled says an administrator turned it off, so choosers leave it out.
	Disabled bool `json:"disabled,omitempty"`
}

// catalogue is the models Studio offers, as an OpenAI list.
type catalogue struct {
	Object string       `json:"object"`
	Data   []modelEntry `json:"data"`
	// Speeds are the models Fast and Quality come to for the account, by kind (image, edit or video)
	// then class, and Defaults what each kind does with no model named (generation.Service.ResolveModel).
	Speeds   map[string]map[string]string     `json:"speeds"`
	Defaults map[string]generation.Resolution `json:"defaults"`
}

// services are what choosing a model asks of Studio's parts.
func (a API) services() plugin.Services {
	return plugin.Services{Store: a.DB, Media: a.Media, Radiance: a.Radiance, Queue: a.Queue, Assistant: a.Assistant, Cloud: a.Plugins["cloud"].Cloud}
}

func (a API) generation() generation.Service {
	return generation.Service{Services: a.services()}
}

// generationError answers what generation refuses: a request to mend with 400, and a clip whose
// frame can't be read with 422.
func generationError(err error) error {
	if e, ok := errors.AsType[generation.Invalid](err); ok {
		return plugin.Refuse(http.StatusBadRequest, e.Reason)
	}
	if e, ok := errors.AsType[generation.Unavailable](err); ok {
		return plugin.Refuse(http.StatusBadRequest, e.Message)
	}
	if errors.Is(err, media.ErrFrame) {
		return plugin.Refuse(http.StatusUnprocessableEntity, err.Error())
	}
	return core.ItemError(err)
}

func (a API) models(ctx context.Context, account accounts.Account, _ plugin.None) (catalogue, error) {
	// Everything here reads one list, so what is offered and what each class comes to agree.
	choices := a.generation().Once(ctx, account)
	models, err := choices.Models(ctx, account)
	if err != nil {
		return catalogue{}, plugin.UpstreamError(err)
	}
	unread := plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	offered, err := choices.Offered(ctx, account)
	if err != nil {
		return catalogue{}, unread
	}
	unreviewed, err := a.DB.Models.Unreviewed(ctx, "models")
	if err != nil {
		return catalogue{}, unread
	}
	disabled, err := a.DB.Models.Disabled(ctx, "models")
	if err != nil {
		return catalogue{}, unread
	}
	speeds, err := choices.SpeedModels(ctx, account)
	if err != nil {
		return catalogue{}, unread
	}
	defaults, err := choices.Resolved(ctx, account)
	if err != nil {
		return catalogue{}, unread
	}
	brands := radiance.Brands(models)
	entries := make([]modelEntry, 0, len(offered))
	for _, o := range offered {
		model := o.Model
		var familyName string
		if model.Metadata.FamilyName != "" {
			familyName = cmp.Or(brands[model.Metadata.FamilyName], modelnames.FromID(model.Metadata.FamilyName))
		}
		var loraBases []string
		if !model.NoLoRAs() {
			loraBases = model.Metadata.LoRABaseModels
		}
		entries = append(entries, modelEntry{model.ID, o.Name, model.State, o.Capabilities, model.Metadata.FamilyName, familyName, model.Metadata.Civitai, loraBases, a.Queue.TwoWays(model.ID), unreviewed[model.ID], disabled[model.ID]})
	}
	return catalogue{"list", entries, speeds, defaults}, nil
}

// modelTimes is how long each media model usually takes here, from Studio's own finished jobs.
func (a API) modelTimes(ctx context.Context, account accounts.Account, _ plugin.None) (map[string]float64, error) {
	times, err := a.generation().ModelTimes(ctx, account)
	if err != nil {
		return nil, plugin.Refuse(http.StatusInternalServerError, "Studio could not read model times")
	}
	return times, nil
}

// jobForm is a job submission: a kind, a provider (Radiance when blank), a model, a request by
// Studio's names, an optional parent, an optional Iterate trail and an optional run it shares with
// its title. A cloud model makes one image a request, so its count is how many times the job repeats.
type jobForm struct {
	Kind     string              `json:"kind"`
	Provider provenance.Provider `json:"provider,omitempty"`
	Model    string              `json:"model"`
	Request  jobs.JobInput       `json:"request"`
	ParentID *int64              `json:"parentId"`
	// Action is what the job does to its parent, such as edit or animate.
	Action string `json:"action,omitempty"`
	// Trail is the Iterate trail the job adds a step to, kept as its origin reference.
	Trail string `json:"trail,omitempty"`
	// Run names what was submitted together, such as one step's variations, whose jobs share a set.
	Run string `json:"run,omitempty"`
	// Title names the run's set.
	Title string `json:"title,omitempty"`
	// Fault is what an edit repairs, as Fix This has it, empty where the person named none; unset
	// for any other job.
	Fault *string `json:"fault,omitempty"`
}

// jobInput reads a jobForm, up to the size of a mask's, answering a bad one itself.
func jobInput(w http.ResponseWriter, r *http.Request) (jobs.Job, int, bool) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	decoder := json.NewDecoder(r.Body)
	var input jobForm
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&input)
	if err == nil {
		err = decoder.Decode(new(any))
	}
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		plugin.Problem(w, http.StatusRequestEntityTooLarge, "Job request exceeds 32 MiB")
		return jobs.Job{}, 0, false
	}
	if !errors.Is(err, io.EOF) {
		return jobs.Job{}, 0, core.Lookup(w, generationError(generation.ErrSubmission))
	}
	job, repeat, err := generation.Submission(input).Job()
	return job, repeat, core.Lookup(w, generationError(err))
}

func (a API) createJob(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	job, repeat, ok := jobInput(w, r)
	if !ok {
		return
	}
	// The jobs submitted together are one run; the first answers and the rest arrive as events.
	jobs, err := a.generation().Submit(r.Context(), account, job, repeat)
	if core.Lookup(w, generationError(err)) {
		plugin.JSON(w, http.StatusAccepted, jobs[0])
	}
}

type jobQuery struct {
	core.PageQuery
	Group  string   `json:"-" query:"group"`
	IDs    []string `json:"-" query:"id"`
	Status string   `json:"-" query:"status"`
}

func (a API) listJobs(ctx context.Context, account accounts.Account, in jobQuery) (core.Page[jobs.Job], error) {
	var none core.Page[jobs.Job]
	if len(in.IDs) > 0 {
		if len(in.IDs) > 200 {
			return none, plugin.ToolError{Message: "Too many job IDs"}
		}
		ids := make([]int64, 0, len(in.IDs))
		for _, raw := range in.IDs {
			id, err := core.Positive(raw)
			if err != nil {
				return none, plugin.ToolError{Message: "Invalid job ID"}
			}
			ids = append(ids, id)
		}
		listed, err := a.DB.Jobs.JobsByID(ctx, account.ID, ids)
		a.Queue.Annotate(ctx, listed)
		return core.Page[jobs.Job]{Items: listed}, core.ItemError(err)
	}
	before, limit, err := in.Before()
	if err != nil {
		return none, err
	}
	var statuses []string
	if in.Status != "" {
		statuses = strings.Split(in.Status, ",")
		for _, status := range statuses {
			if !slices.Contains(jobs.JobStatuses, status) {
				return none, plugin.ToolError{Message: "Unknown job status"}
			}
		}
	}
	var group int64
	if in.Group != "" {
		if group, err = core.Positive(in.Group); err != nil {
			return none, plugin.ToolError{Message: "Invalid job group"}
		}
	}
	listed, err := a.DB.Jobs.ListJobs(ctx, account.ID, group, before, limit+1, statuses...)
	if err != nil {
		return none, core.ItemError(err)
	}
	a.Queue.Annotate(ctx, listed)
	return core.PageOf(listed, limit, func(job jobs.Job) int64 { return job.ID }), nil
}

type jobID struct {
	ID int64 `json:"-" path:"id" label:"job"`
}

func (a API) job(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.DB.Jobs.Job(ctx, account.ID, in.ID)
	// An administrator may read anyone's job while Unfinished Items lists it.
	if errors.Is(err, sql.ErrNoRows) && account.Role == accounts.Administrator {
		job, err = a.DB.Jobs.AnyJob(ctx, account.ID, in.ID)
	}
	if err != nil {
		return jobs.Job{}, core.ItemError(err)
	}
	annotated := []jobs.Job{job}
	a.Queue.Annotate(ctx, annotated)
	return annotated[0], nil
}

type jobHistory struct {
	Steps provenance.PromptHistory `json:"steps"`
}

// jobHistory is the steps a job's prompt has taken, for one whose results don't show them: a failed
// one in Activity, and a chat's run.
func (a API) jobHistory(ctx context.Context, account accounts.Account, in jobID) (jobHistory, error) {
	steps, err := a.DB.Jobs.JobPromptHistory(ctx, account.ID, in.ID)
	out := jobHistory{Steps: modelnames.ShownHistory(ctx, a.DB.Models, steps)}
	if out.Steps == nil {
		out.Steps = provenance.PromptHistory{}
	}
	return out, core.ItemError(err)
}

type jobSettings struct {
	Settings provenance.Settings `json:"settings"`
	Mask     string              `json:"mask,omitempty"`
	// Characters are the saved characters the job shows.
	Characters []int64 `json:"characters"`
}

// jobSettings answers what a job asked for, by Studio's names and with its mask, for Edit in
// Composer to restore.
func (a API) jobSettings(ctx context.Context, account accounts.Account, in jobID) (jobSettings, error) {
	job, err := a.DB.Jobs.JobRequest(ctx, account.ID, in.ID)
	if err != nil {
		return jobSettings{}, core.ItemError(err)
	}
	var request struct {
		Mask string `json:"mask"`
	}
	_ = json.Unmarshal(job.Request, &request)
	return jobSettings{provenance.SettingsOf(job.Request, job.References, job.LoRATriggers), request.Mask, job.Characters}, nil
}

func (a API) cancelJob(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.Queue.Cancel(ctx, account.ID, in.ID)
	if errors.Is(err, failures.ErrFinishing) {
		err = plugin.ConflictError("Job results are being saved")
	}
	return job, core.ItemError(err)
}

func (a API) preview(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		plugin.Problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	preview, ok := a.Queue.Preview(account.ID, n, index)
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

func (a API) upscaleOptions(ctx context.Context, account accounts.Account, _ plugin.None) (jobrequest.UpscaleOptions, error) {
	options, err := a.Queue.UpscaleOptions(ctx, account)
	return options, core.ItemError(err)
}

type modelQuery struct {
	Model string `json:"-" query:"model"`
}

type voices struct {
	Voices []string `json:"voices"`
}

// voices lists the library voices Radiance offers an audio model.
func (a API) voices(ctx context.Context, account accounts.Account, in modelQuery) (voices, error) {
	if err := a.DB.Accounts.CheckModel(ctx, account, in.Model); err != nil {
		return voices{}, core.ItemError(err)
	}
	names, err := a.Radiance.Voices(ctx, in.Model)
	return voices{names}, plugin.UpstreamError(err)
}
