package httpapi

import (
	"cmp"
	"context"
	crand "crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"math/rand/v2"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

type modelEntry struct {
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
	// Disabled says an administrator turned it off, so choosers leave it out.
	Disabled bool `json:"disabled,omitempty"`
}

// catalogue is the models Studio offers, as an OpenAI list.
type catalogue struct {
	Object string       `json:"object"`
	Data   []modelEntry `json:"data"`
	// Speeds are the models Fast and Quality come to for the account, by kind (image, edit or video)
	// then class, and Defaults what each kind does with no model named (tools.ResolveModel).
	Speeds   map[string]map[string]string `json:"speeds"`
	Defaults map[string]tools.Resolution  `json:"defaults"`
}

// services are what choosing a model asks of Studio's parts.
func (a API) services() plugin.Services {
	return plugin.Services{Store: a.DB, Radiance: a.Radiance, Queue: a.Queue, Assistant: a.Assistant, Cloud: a.Plugins["cloud"].Cloud}
}

func (a API) models(ctx context.Context, account store.Account, _ plugin.None) (catalogue, error) {
	models, err := a.Radiance.Catalogue(ctx, a.DB, account)
	if err != nil {
		return catalogue{}, plugin.UpstreamError(err)
	}
	unread := plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	names, err := library.ModelNames(ctx, a.DB)
	if err != nil {
		return catalogue{}, unread
	}
	cards, err := library.Capabilities(ctx, a.DB, models)
	if err != nil {
		return catalogue{}, unread
	}
	unreviewed, err := a.DB.Unreviewed(ctx, "models")
	if err != nil {
		return catalogue{}, unread
	}
	disabled, err := a.DB.Disabled(ctx, "models")
	if err != nil {
		return catalogue{}, unread
	}
	speeds, err := tools.SpeedModels(ctx, a.services(), account)
	if err != nil {
		return catalogue{}, unread
	}
	defaults, err := tools.Resolved(ctx, a.services(), account)
	if err != nil {
		return catalogue{}, unread
	}
	parts := account.Access.Features["promptAssistant"]
	brands := radiance.Brands(models)
	entries := make([]modelEntry, 0, len(models))
	for _, model := range models {
		if model.Member {
			continue
		}
		name := library.ModelName(model, names[model.ID])
		card := cards[model.ID]
		if !parts {
			card = card.WithoutParts()
		}
		var familyName string
		if model.Metadata.FamilyName != "" {
			familyName = cmp.Or(brands[model.Metadata.FamilyName], radiance.ModelName(model.Metadata.FamilyName))
		}
		var loraBases []string
		if !model.NoLoRAs() {
			loraBases = model.Metadata.LoRABaseModels
		}
		entries = append(entries, modelEntry{model.ID, name, model.State, card, model.Metadata.FamilyName, familyName, model.Metadata.Civitai, loraBases, a.Queue.TwoWays(model.ID), unreviewed[model.ID], disabled[model.ID]})
	}
	return catalogue{"list", entries, speeds, defaults}, nil
}

// modelTimes is how long each media model usually takes here, from Studio's own finished jobs.
func (a API) modelTimes(ctx context.Context, account store.Account, _ plugin.None) (map[string]float64, error) {
	unread := plugin.Refuse(http.StatusInternalServerError, "Studio could not read model times")
	times, err := a.DB.TypicalTimes(ctx)
	if err != nil {
		return nil, unread
	}
	var restricted *store.Restricted
	if !account.Access.Features["uncensoredModels"] {
		if restricted, err = a.DB.RestrictedModels(ctx); err != nil {
			return nil, unread
		}
	}
	for model := range times {
		if !account.AllowsModel(model) || restricted.Has(model) {
			delete(times, model)
		}
	}
	return times, nil
}

// jobForm is a job submission: a kind, a provider (Radiance when blank), a model, a request by
// Studio's names, an optional parent, an optional Iterate trail and an optional run it shares with
// its title. A cloud model makes one image a request, so its count is how many times the job repeats.
type jobForm struct {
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
	// Fault is what an edit repairs, as Fix This has it, empty where the person named none; unset
	// for any other job.
	Fault *string `json:"fault,omitempty"`
}

// maxFault is the longest fault a job may name, as Chat's Inspect takes.
const maxFault = 500

// jobInput reads a jobForm, up to the size of a mask's, answering a bad one itself.
func jobInput(w http.ResponseWriter, r *http.Request) (store.Job, int, bool) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	decoder := json.NewDecoder(r.Body)
	var input jobForm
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
		len(input.Title) > store.MaxTitle || input.Title != "" && input.Run == "" ||
		input.Fault != nil && (input.Action != "edit" || input.Trail != "" || utf8.RuneCountInString(*input.Fault) > maxFault) {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			plugin.Problem(w, http.StatusRequestEntityTooLarge, "Job request exceeds 32 MiB")
			return store.Job{}, 0, false
		}
		plugin.Problem(w, http.StatusBadRequest, "Provide a job kind, model and request object, a parent for any action, a run for any title and an edit for any fault")
		return store.Job{}, 0, false
	}
	job := input.Request.Job(input.Kind, input.Provider)
	job.Model, job.ParentID, job.Action, job.OriginRef = input.Model, input.ParentID, input.Action, input.Trail
	job.Run, job.SetTitle = input.Run, input.Title
	if input.Fault != nil {
		job.OriginDetail = store.FixDetail(strings.TrimSpace(*input.Fault))
	}
	return job, repeat, true
}

func (a API) createJob(w http.ResponseWriter, r *http.Request, account store.Account) {
	job, repeat, ok := jobInput(w, r)
	if !ok {
		return
	}
	if err := a.Media.Extend(r.Context(), account.ID, &job); errors.Is(err, media.ErrFrame) {
		plugin.Problem(w, http.StatusUnprocessableEntity, err.Error())
		return
	} else if !lookup(w, err) {
		return
	}
	// The jobs submitted together are one run; the first answers and the rest arrive as events.
	jobs := wildcardJobs(job, repeat)
	if lookup(w, a.Queue.AdmitBatch(r.Context(), account, jobs, nil)) {
		plugin.JSON(w, http.StatusAccepted, jobs[0])
	}
}

// wildcardJobs repeats a job, or, where its prompt has {a|b|c} wildcards, makes one for each item it
// asks for with its own options. The job's seed also picks the options, so it repeats the run.
func wildcardJobs(job store.Job, repeat int) []store.Job {
	jobs := slices.Repeat([]store.Job{job}, repeat)
	var request map[string]json.RawMessage
	_ = json.Unmarshal(job.Request, &request)
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	count, seed := repeat, rand.Uint64()
	_ = json.Unmarshal(request["n"], &count)
	seeded := json.Unmarshal(request["seed"], &seed) == nil
	// Admission refuses a count out of range.
	if count < 1 || count > store.MaxImageCount {
		return jobs
	}
	resolved := prompts.Wildcards(prompt, count, rand.New(rand.NewPCG(seed, 0)))
	if resolved[0] == prompt {
		return jobs
	}
	// A shared run lists them as one from the start, before any has a result.
	if job.Run == "" {
		job.Run = "wildcards:" + crand.Text()
	}
	jobs = slices.Repeat([]store.Job{job}, count)
	for i := range jobs {
		request["prompt"], _ = json.Marshal(resolved[i])
		if _, ok := request["n"]; ok {
			request["n"] = json.RawMessage("1")
		}
		// Each image takes the seed it would have had in one batch.
		if seeded {
			request["seed"], _ = json.Marshal(seed + uint64(i))
		}
		jobs[i].Request, _ = json.Marshal(request)
	}
	return jobs
}

type jobQuery struct {
	pageQuery
	Group  string   `json:"-" query:"group"`
	IDs    []string `json:"-" query:"id"`
	Status string   `json:"-" query:"status"`
}

func (a API) listJobs(ctx context.Context, account store.Account, in jobQuery) (listPage[store.Job], error) {
	var none listPage[store.Job]
	if len(in.IDs) > 0 {
		if len(in.IDs) > 200 {
			return none, plugin.ToolError{Message: "Too many job IDs"}
		}
		ids := make([]int64, 0, len(in.IDs))
		for _, raw := range in.IDs {
			id, err := positive(raw)
			if err != nil {
				return none, plugin.ToolError{Message: "Invalid job ID"}
			}
			ids = append(ids, id)
		}
		jobs, err := a.DB.JobsByID(ctx, account.ID, ids)
		a.Queue.Annotate(ctx, jobs)
		return listPage[store.Job]{Items: jobs}, itemError(err)
	}
	before, limit, err := in.before()
	if err != nil {
		return none, err
	}
	var statuses []string
	if in.Status != "" {
		statuses = strings.Split(in.Status, ",")
		for _, status := range statuses {
			if !slices.Contains(store.JobStatuses, status) {
				return none, plugin.ToolError{Message: "Unknown job status"}
			}
		}
	}
	var group int64
	if in.Group != "" {
		if group, err = positive(in.Group); err != nil {
			return none, plugin.ToolError{Message: "Invalid job group"}
		}
	}
	jobs, err := a.DB.ListJobs(ctx, account.ID, group, before, limit+1, statuses...)
	if err != nil {
		return none, itemError(err)
	}
	a.Queue.Annotate(ctx, jobs)
	return pageOf(jobs, limit, func(job store.Job) int64 { return job.ID }), nil
}

type jobID struct {
	ID int64 `json:"-" path:"id" label:"job"`
}

func (a API) job(ctx context.Context, account store.Account, in jobID) (store.Job, error) {
	job, err := a.DB.Job(ctx, account.ID, in.ID)
	// An administrator may read anyone's job, as Unfinished Items lists them.
	if errors.Is(err, sql.ErrNoRows) && account.Role == store.Administrator {
		job, err = a.DB.AnyJob(ctx, account.ID, in.ID)
	}
	if err != nil {
		return store.Job{}, itemError(err)
	}
	annotated := []store.Job{job}
	a.Queue.Annotate(ctx, annotated)
	return annotated[0], nil
}

type jobHistory struct {
	Steps store.PromptHistory `json:"steps"`
}

// jobHistory is the steps a job's prompt has taken, for one whose results don't show them: a failed
// one in Activity, and a chat's run.
func (a API) jobHistory(ctx context.Context, account store.Account, in jobID) (jobHistory, error) {
	steps, err := a.DB.JobPromptHistory(ctx, account.ID, in.ID)
	out := jobHistory{Steps: radiance.ShownHistory(ctx, a.DB, steps)}
	if out.Steps == nil {
		out.Steps = store.PromptHistory{}
	}
	return out, itemError(err)
}

type jobSettings struct {
	Settings store.Settings `json:"settings"`
	Mask     string         `json:"mask,omitempty"`
	// Characters are the saved characters the job shows.
	Characters []int64 `json:"characters"`
}

// jobSettings answers what a job asked for, by Studio's names and with its mask, for Edit in
// Composer to restore.
func (a API) jobSettings(ctx context.Context, account store.Account, in jobID) (jobSettings, error) {
	job, err := a.DB.JobRequest(ctx, account.ID, in.ID)
	if err != nil {
		return jobSettings{}, itemError(err)
	}
	var request struct {
		Mask string `json:"mask"`
	}
	_ = json.Unmarshal(job.Request, &request)
	return jobSettings{store.SettingsOf(job.Request, job.References, job.LoRATriggers), request.Mask, job.Characters}, nil
}

func (a API) cancelJob(ctx context.Context, account store.Account, in jobID) (store.Job, error) {
	job, err := a.Queue.Cancel(ctx, account.ID, in.ID)
	if errors.Is(err, queue.ErrFinishing) {
		err = plugin.ConflictError("Job results are being saved")
	}
	return job, itemError(err)
}

func (a API) preview(w http.ResponseWriter, r *http.Request, account store.Account) {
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

func (a API) upscaleOptions(ctx context.Context, account store.Account, _ plugin.None) (queue.UpscaleOptions, error) {
	options, err := a.Queue.UpscaleOptions(ctx, account)
	return options, itemError(err)
}

type modelQuery struct {
	Model string `json:"-" query:"model"`
}

type voices struct {
	Voices []string `json:"voices"`
}

// voices lists the library voices Radiance offers an audio model.
func (a API) voices(ctx context.Context, account store.Account, in modelQuery) (voices, error) {
	if err := a.DB.CheckModel(ctx, account, in.Model); err != nil {
		return voices{}, itemError(err)
	}
	names, err := a.Radiance.Voices(ctx, in.Model)
	return voices{names}, plugin.UpstreamError(err)
}
