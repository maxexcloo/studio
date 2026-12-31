package assistant

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// trailStepBudget bounds writing an Iterate step, which may wait for a chat model to load.
const trailStepBudget = 4 * time.Minute

// TrailStepInput asks for an Iterate step whose prompt a chat model writes from an earlier one.
type TrailStepInput struct {
	// Trail is the trail the step joins, as its jobs' origin reference.
	Trail string `json:"trail"`
	// Key is the client's own name for the step, which its event repeats.
	Key string `json:"key,omitempty"`
	// Model is the chat model that writes.
	Model string `json:"model"`
	// BasePrompt is the prompt being changed or varied.
	BasePrompt string `json:"basePrompt"`
	// Change is the change asked for, or what to vary.
	Change string `json:"change,omitempty"`
	// Title names the step's set; without one it is the change.
	Title string `json:"title,omitempty"`
	// Vary writes variations of the prompt rather than one change to it.
	Vary bool `json:"vary,omitempty"`
	// Variants is how many variations to write.
	Variants int `json:"variants,omitempty"`
	// SourceID is the item the composer's draft came from.
	SourceID int64 `json:"sourceId,omitempty"`
	// Job is the generation the written prompt runs on.
	Job trailJob `json:"job"`
}

type trailJob struct {
	Kind     string              `json:"kind"`
	Provider provenance.Provider `json:"provider,omitempty"`
	Model    string              `json:"model"`
	Request  jobs.JobInput       `json:"request"`
}

// trailStepWritten is a step's prompt and the jobs making it, or why Studio could not write it.
type trailStepWritten struct {
	Trail  string `json:"trail"`
	Key    string `json:"key"`
	Prompt string `json:"prompt,omitempty"`
	Change string `json:"change,omitempty"`
	// Varied says each job has a prompt of its own, varied from Prompt.
	Varied bool    `json:"varied"`
	JobIDs []int64 `json:"jobIds,omitempty"`
	Error  string  `json:"error,omitempty"`
}

type TrailStepStarted struct {
	Status string `json:"status"`
	Key    string `json:"key"`
	Trail  string `json:"trail"`
}

// ServeTrailStep checks an Iterate step and answers 202, then writes and queues it apart from the
// request, so it finishes whatever becomes of the page. A "trail-step" event brings the outcome.
func (s *Service) ServeTrailStep(w http.ResponseWriter, r *http.Request, a accounts.Account) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	// A job's request may carry an inpainting mask, as POST /api/jobs takes.
	var input TrailStepInput
	if !plugin.DecodeLimit(w, r, &input, 32<<20) {
		return
	}
	input.Change = strings.TrimSpace(input.Change)
	if !respond(w, s.checkTrailStep(r.Context(), a, input)) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		respond(w, ErrStopping)
		return
	}
	s.wg.Go(func() { s.backgroundTrailStep(a, input) })
	plugin.JSON(w, http.StatusAccepted, TrailStepStarted{"writing", input.Key, input.Trail})
}

// checkTrailStep refuses a step that could not be written or run, before any writing starts.
func (s *Service) checkTrailStep(ctx context.Context, a accounts.Account, input TrailStepInput) error {
	if !a.Access.Features["promptAssistant"] {
		return accounts.FeatureError("promptAssistant")
	}
	if !strings.HasPrefix(input.Trail, "trail:") || len(input.Trail) > 64 || len(input.Key) > 64 ||
		strings.TrimSpace(input.BasePrompt) == "" || len(input.BasePrompt) > 16384 ||
		len(input.Change) > 16384 || input.Change == "" && !input.Vary {
		return plugin.ErrToolArguments
	}
	if _, err := s.Texts().Ready(ctx, a, input.Model); err != nil {
		return err
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return err
	}
	if c, err := s.Generation(ctx, models, input.Job.Model); err != nil {
		return err
	} else if c.Kind != input.Job.Kind {
		return ErrGeneration
	}
	job, err := s.trailJob(ctx, a, input, map[string]json.RawMessage{"prompt": asText(input.BasePrompt)})
	if err != nil {
		return err
	}
	// Queuing swaps a starting clip for its last frame, which the check doesn't save.
	clip, _, err := s.Media.StartClip(ctx, a.ID, job)
	if err != nil {
		return err
	}
	if clip >= 0 {
		job.References = slices.Delete(job.References, clip, clip+1)
	}
	return s.Queue.Check(ctx, a, job)
}

// trailJob is the step's job with the written settings in place of its own.
func (s *Service) trailJob(ctx context.Context, a accounts.Account, input TrailStepInput, written map[string]json.RawMessage) (jobs.Job, error) {
	job := input.Job.Request.Job(input.Job.Kind, input.Job.Provider)
	job.Model, job.OriginRef = input.Job.Model, input.Trail
	// A step still shows who the one it changes or varies did, beside anyone the composer adds.
	shown, err := s.Store.Jobs.TrailCharacters(ctx, a.ID, input.Trail, input.BasePrompt)
	if err != nil {
		return job, err
	}
	if len(shown) == 0 && job.Characters == nil && input.SourceID != 0 {
		if source, err := s.Store.Items.Media(ctx, a.ID, input.SourceID); err == nil {
			shown = source.Characters
		}
	}
	job.Characters = append(job.Characters, shown...)
	job.SetTitle = wording.Truncate(cmp.Or(strings.TrimSpace(input.Title), input.Change, "Vary"), items.MaxTitle)
	var request map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &request); err != nil {
		return job, err
	}
	for key, value := range written {
		request[key] = value
	}
	job.Request, err = json.Marshal(request)
	return job, err
}

// steps are those that led to a step's written prompt, from the one it changed or varied. made are
// those a variation took from its idea.
func (in TrailStepInput) steps(prompt, writer string, made provenance.PromptHistory) provenance.PromptHistory {
	negative := in.Job.Request.Negative
	var led provenance.PromptHistory
	if in.Job.Request.History.Valid() {
		led = in.Job.Request.History
	}
	kind := provenance.StepIterate
	if in.Vary || len(made) > 0 {
		kind = provenance.StepVaried
	}
	return variedFrom(led.LedTo(in.BasePrompt, negative), made, provenance.PromptStep{Step: kind, Model: writer, Detail: wording.Truncate(in.Change, maxChange), Prompt: prompt, Negative: negative})
}

// variedFrom adds last to the steps that led to it, after the idea it was written from where made says
// one, with who wrote it and the guide it followed.
func variedFrom(led, made provenance.PromptHistory, last provenance.PromptStep) provenance.PromptHistory {
	for _, step := range made {
		if step.Step == provenance.StepIdea {
			led = led.With(step)
			continue
		}
		last.Model = step.Model
		last.Detail = strings.TrimSuffix(strings.TrimPrefix(last.Detail+" · "+step.Detail, " · "), " · ")
	}
	return led.With(last)
}

func asText(text string) json.RawMessage {
	raw, _ := json.Marshal(text)
	return raw
}

// backgroundTrailStep writes and queues a step, and tells the account's pages how it went.
func (s *Service) backgroundTrailStep(a accounts.Account, input TrailStepInput) {
	ctx, cancel := context.WithTimeout(radiance.WithTrace(s.Context), trailStepBudget)
	defer cancel()
	ctx = fleet.ShowLoads(ctx, s.Publish, s.Radiance, s.Store, a)
	out, err := s.writeTrailStep(ctx, a, input)
	if err != nil {
		if s.Context.Err() != nil {
			err = ErrStopping
		}
		slog.Warn("Studio could not write an Iterate step", "trail", input.Trail, "trace", radiance.Trace(ctx), "error", err)
		out = trailStepWritten{Error: plugin.Words(Answer(err))}
	}
	out.Trail, out.Key = input.Trail, input.Key
	trailStepReady.Publish(s.Publish, a.ID, out)
}

func (s *Service) writeTrailStep(ctx context.Context, a accounts.Account, input TrailStepInput) (trailStepWritten, error) {
	ctx = asking.WithJob(ctx, "vary")
	ctx = asking.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	ask := Input{Action: "vary", Model: input.Model, GenerationModel: input.Job.Model, Prompt: input.BasePrompt,
		Change: input.Change, Variants: input.Variants, SourceID: input.SourceID}
	for _, lora := range input.Job.Request.LoRAs {
		ask.LoRAs = append(ask.LoRAs, lora.Name)
	}
	for _, ref := range input.Job.Request.References {
		ask.ReferenceIDs = append(ask.ReferenceIDs, ref.ID)
	}
	ask.Context = s.sourceContext(ctx, a.ID, ask)
	steps, err := s.TrailContext(ctx, a.ID, input.Trail, 0)
	if err != nil {
		return trailStepWritten{}, err
	}
	for _, step := range steps {
		if !strings.Contains(ask.Context, step) {
			ask.Context += "\n" + step
		}
	}
	if !input.Vary {
		ask.Action, ask.Mode = "ask-change", rewriting.ActionRecreate
		settings := map[string]json.RawMessage{}
		if input.Job.Request.Negative != "" {
			settings["negative_prompt"] = asText(input.Job.Request.Negative)
		}
		if input.Job.Request.Seed != nil {
			raw, _ := json.Marshal(uint64(*input.Job.Request.Seed))
			settings["seed"] = raw
		}
		if input.Job.Request.Sampler != "" {
			settings["sampler"] = asText(input.Job.Request.Sampler)
		}
		if input.Job.Request.Scheduler != "" {
			settings["scheduler"] = asText(input.Job.Request.Scheduler)
		}
		if len(settings) > 0 {
			ask.Settings = settings
		}
	}
	ctx, writers := asking.WithWriters(ctx)
	draft, err := s.Assist(ctx, a, ask)
	if err != nil {
		return trailStepWritten{}, err
	}
	if !input.Vary {
		s.Heard(ctx, a.ID, "", input.Change)
	}
	out := trailStepWritten{Prompt: input.BasePrompt, Varied: len(draft.Variations) > 0}
	written := draft.Patch
	if written == nil {
		written = map[string]json.RawMessage{}
	}
	// Radiance reads the seed as a number.
	var seed provenance.Seed
	if json.Unmarshal(written["seed"], &seed) == nil {
		written["seed"], _ = json.Marshal(uint64(seed))
	}
	prompts, run := draft.Variations, "vary:"+rand.Text()
	if out.Varied {
		if input.Job.Kind == "image" {
			written["n"] = json.RawMessage("1")
		}
	} else {
		_ = json.Unmarshal(written["prompt"], &out.Prompt)
		prompts, run = []string{out.Prompt}, "step:"+rand.Text()
	}
	// One prompt refused leaves the others.
	var refused error
	for i, prompt := range prompts {
		var made provenance.PromptHistory
		if i < len(draft.VariationSteps) {
			made = draft.VariationSteps[i]
		}
		written["prompt"] = asText(prompt)
		job, err := s.trailJob(ctx, a, input, written)
		if err == nil {
			job.History = input.steps(prompt, writers.Last(), made)
			if err = s.Media.Extend(ctx, a.ID, &job); errors.Is(err, media.ErrFrame) {
				err = plugin.InputError(err.Error())
			}
		}
		if err == nil {
			// The run gives the step its titled set as it is queued, and variations share it.
			job.Run = run
			out.Change = job.SetTitle
			job, err = s.Queue.Admit(ctx, a, job)
		}
		if err != nil {
			refused = err
			continue
		}
		out.JobIDs = append(out.JobIDs, job.ID)
	}
	if len(out.JobIDs) == 0 {
		return trailStepWritten{}, refused
	}
	return out, nil
}
