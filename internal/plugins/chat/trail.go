package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// trailStepBudget bounds writing an Iterate step, which may wait for a chat model to load.
const trailStepBudget = 4 * time.Minute

// trailStepInput asks for an Iterate step whose prompt a chat model writes from an earlier one.
type trailStepInput struct {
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
	// Job is the generation the written prompt runs on.
	Job trailJob `json:"job"`
}

type trailJob struct {
	Kind     string         `json:"kind"`
	Provider store.Provider `json:"provider,omitempty"`
	Model    string         `json:"model"`
	Request  store.JobInput `json:"request"`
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

// trailStep checks an Iterate step and answers 202, then writes and queues it apart from the
// request, so it finishes whatever becomes of the page. A "trail-step" event brings the outcome.
func (s *service) trailStep(w http.ResponseWriter, r *http.Request, a store.Account) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(media.UploadTime))
	// A job's request may carry an inpainting mask, as POST /api/jobs takes.
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20))
	decoder.DisallowUnknownFields()
	var input trailStepInput
	if decoder.Decode(&input) != nil || !errors.Is(decoder.Decode(new(any)), io.EOF) {
		plugin.Problem(w, http.StatusBadRequest, "Invalid JSON request")
		return
	}
	input.Change = strings.TrimSpace(input.Change)
	if !respond(w, s.checkTrailStep(r.Context(), a, input)) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		respond(w, errStopping)
		return
	}
	s.wg.Go(func() { s.backgroundTrailStep(a, input) })
	plugin.JSON(w, http.StatusAccepted, map[string]string{"status": "writing", "key": input.Key, "trail": input.Trail})
}

// checkTrailStep refuses a step that could not be written or run, before any writing starts.
func (s *service) checkTrailStep(ctx context.Context, a store.Account, input trailStepInput) error {
	if !a.Access.Features["promptAssistant"] {
		return store.FeatureError("promptAssistant")
	}
	if !strings.HasPrefix(input.Trail, "trail:") || len(input.Trail) > 64 || len(input.Key) > 64 ||
		strings.TrimSpace(input.BasePrompt) == "" || len(input.BasePrompt) > 16384 ||
		len(input.Change) > 16384 || input.Change == "" && !input.Vary {
		return plugin.ErrToolArguments
	}
	if _, err := s.assistantModel(ctx, a, input.Model); err != nil {
		return err
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return err
	}
	if c, err := s.generation(ctx, models, input.Job.Model); err != nil {
		return err
	} else if c.Kind != input.Job.Kind {
		return errGeneration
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
	asked := []string{input.BasePrompt, input.Change, input.Title}
	if clip >= 0 {
		lineage, err := s.Store.LineageText(ctx, a.ID, []int64{job.References[clip].ID})
		if err != nil {
			return err
		}
		asked = append(asked, lineage...)
		job.References = slices.Delete(job.References, clip, clip+1)
	}
	return s.Queue.Check(queue.WithAsked(ctx, asked), a, job)
}

func trailReferenceIDs(refs []store.Reference) []int64 {
	var ids []int64
	for _, ref := range refs {
		if ref.ID > 0 {
			ids = append(ids, ref.ID)
		}
	}
	return ids
}

// trailJob is the step's job with the written settings in place of its own.
func (s *service) trailJob(ctx context.Context, a store.Account, input trailStepInput, written map[string]json.RawMessage) (store.Job, error) {
	job := input.Job.Request.Job(input.Job.Kind, input.Job.Provider)
	job.Model, job.OriginRef = input.Job.Model, input.Trail
	job.SetTitle = radiance.Truncate(cmp.Or(strings.TrimSpace(input.Title), input.Change, "Vary"), store.MaxTitle)
	var request map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &request); err != nil {
		return job, err
	}
	for key, value := range written {
		request[key] = value
	}
	var err error
	job.Request, err = json.Marshal(request)
	return job, err
}

func asText(text string) json.RawMessage {
	raw, _ := json.Marshal(text)
	return raw
}

// backgroundTrailStep writes and queues a step, and tells the account's pages how it went.
func (s *service) backgroundTrailStep(a store.Account, input trailStepInput) {
	ctx, cancel := context.WithTimeout(s.Context, trailStepBudget)
	defer cancel()
	out, err := s.writeTrailStep(ctx, a, input)
	if err != nil {
		if s.Context.Err() != nil {
			err = errStopping
		}
		slog.Warn("Studio could not write an Iterate step", "trail", input.Trail, "error", err)
		out = trailStepWritten{Error: problemOf(err)}
	}
	out.Trail, out.Key = input.Trail, input.Key
	s.Publish(a.ID, "trail-step", out)
}

// problemOf is what a route would answer for an error.
func problemOf(err error) string {
	w := httptest.NewRecorder()
	respond(w, err)
	var problem struct{ Error string }
	_ = json.Unmarshal(w.Body.Bytes(), &problem)
	return problem.Error
}

func (s *service) writeTrailStep(ctx context.Context, a store.Account, input trailStepInput) (trailStepWritten, error) {
	ctx = queue.WithAsked(radiance.WithJob(ctx, "vary"), []string{input.BasePrompt, input.Change, input.Title})
	ctx = radiance.WithUncensored(ctx, a.Access.Features["uncensoredModels"])
	ask := assistantInput{Action: "vary", Model: input.Model, GenerationModel: input.Job.Model, Prompt: input.BasePrompt,
		Change: input.Change, Variants: input.Variants, ReferenceIDs: trailReferenceIDs(input.Job.Request.References)}
	if !input.Vary {
		ask.Action, ask.Mode = "ask-change", actionRecreate
	}
	draft, err := s.assist(ctx, a, ask)
	if err != nil {
		return trailStepWritten{}, err
	}
	if !input.Vary {
		s.heard(ctx, a.ID, "", input.Change)
	}
	out := trailStepWritten{Prompt: input.BasePrompt, Varied: len(draft.Variations) > 0}
	written := draft.Patch
	if written == nil {
		written = map[string]json.RawMessage{}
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
	for _, prompt := range prompts {
		written["prompt"] = asText(prompt)
		job, err := s.trailJob(ctx, a, input, written)
		if err == nil {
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
