package generate

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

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
	jobs, err := a.Generation.Submit(r.Context(), account, job, repeat)
	if core.Lookup(w, generationError(err)) {
		plugin.JSON(w, http.StatusAccepted, jobs[0])
	}
}

// withJob serves a call on the job a request describes, which can be larger than plugin.Handle reads.
func withJob[Out any](call plugin.Call[jobs.Job, Out]) plugin.Handler {
	return plugin.Raw[jobForm, Out]("json", func(w http.ResponseWriter, r *http.Request, account accounts.Account) {
		job, _, ok := jobInput(w, r)
		if !ok {
			return
		}
		if out, err := call(r.Context(), account, job); plugin.Respond(w, core.ItemError(err), "") {
			plugin.JSON(w, http.StatusOK, out)
		}
	})
}

type jobCheck struct {
	Problems []submitProblem `json:"problems"`
}

type submitProblem struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// checkJob runs the same admission checks as submitting and
// names the request field each problem concerns, so the composer can block Generate inline.
func (a API) checkJob(ctx context.Context, account accounts.Account, job jobs.Job) (jobCheck, error) {
	// Submitting swaps a starting clip for its last frame, which the check doesn't save.
	clip, _, err := a.Media.StartClip(ctx, account.ID, job)
	if err != nil {
		return jobCheck{}, err
	}
	if clip >= 0 {
		job.References = slices.Delete(job.References, clip, clip+1)
	}
	field := ""
	err = a.Queue.Check(ctx, account, job)
	if refused, ok := errors.AsType[failures.FieldError](err); ok {
		field = refused.Field
	} else {
		switch {
		case err == nil:
			return jobCheck{[]submitProblem{}}, nil
		case errors.Is(err, failures.ErrUnknownKind):
			field = "kind"
		case failures.Refusal(err):
			field = "request"
		default:
			return jobCheck{}, err
		}
	}
	return jobCheck{[]submitProblem{{field, err.Error()}}}, nil
}

type estimate struct {
	Seconds *float64 `json:"seconds,omitempty"`
	// Wait is how long the account's work ahead of the job is expected to run.
	Wait    float64 `json:"wait,omitempty"`
	Samples int     `json:"samples"`
}

func (a API) estimate(ctx context.Context, account accounts.Account, job jobs.Job) (estimate, error) {
	job, err := a.Queue.Prepare(ctx, account, job)
	if err != nil {
		return estimate{}, err
	}
	// The composer asks as someone writes in it.
	a.Queue.Attend()
	history, err := a.DB.Jobs.RecentTimings(ctx, account.ID, job.Kind, job.Provider, job.Model)
	if err != nil {
		return estimate{}, err
	}
	result := estimate{Samples: len(history)}
	if seconds, ok := jobs.ExpectedSeconds(job.Request, history); ok {
		result.Seconds = &seconds
	}
	// Cloud work runs beside the rest; local work waits behind what is running or queued.
	if job.Provider != provenance.ProviderCloud {
		ahead, err := a.DB.Jobs.Ahead(ctx, account.ID)
		if err != nil {
			return estimate{}, err
		}
		ahead = slices.DeleteFunc(ahead, func(waiting jobs.Job) bool { return waiting.Status == "queued" && job.Jumps(waiting) })
		wait, _, err := a.DB.Jobs.ExpectedTotal(ctx, account.ID, ahead)
		if err != nil {
			return estimate{}, err
		}
		result.Wait = math.Round(wait)
	}
	return result, nil
}
