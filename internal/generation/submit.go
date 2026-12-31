package generation

import (
	"context"
	crand "crypto/rand"
	"encoding/json"
	"math/rand/v2"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Submission is a job as a person submits it, with its settings already chosen: a kind, a provider
// (Radiance when blank), a model and a request, with what it does to its parent.
type Submission struct {
	Kind     string
	Provider provenance.Provider
	Model    string
	Request  jobs.JobInput
	ParentID *int64
	Action   string
	Trail    string
	Run      string
	Title    string
	Fault    *string
}

// maxFault is the longest fault a job may name, as Chat's Inspect takes.
const maxFault = 500

// ErrSubmission refuses a submission that doesn't hold together.
var ErrSubmission = Invalid{Reason: "Provide a job kind, model and request object, a parent for any action, a run for any title and an edit for any fault"}

// Job is the job submitted and how many times it repeats: a cloud model makes one image a request,
// so its count is how many times the job runs.
func (in Submission) Job() (jobs.Job, int, error) {
	in.Title = strings.TrimSpace(in.Title)
	speed, ok := jobs.SpeedOf(in.Request.Speed)
	in.Request.Speed = speed
	repeat := 1
	if count := in.Request.Count; count != nil && in.Kind == "image" && in.Provider == provenance.ProviderCloud {
		repeat, in.Request.Count = int(*count), nil
	}
	if !ok || repeat < 1 || repeat > settings.MaxImageCount || strings.TrimSpace(in.Model) == "" ||
		!slices.Contains([]string{"audio", "image", "video", "upscale"}, in.Kind) || !slices.Contains([]provenance.Provider{"", provenance.ProviderRadiance, provenance.ProviderCloud}, in.Provider) ||
		!slices.Contains(provenance.Actions, in.Action) || in.Action != "" && in.ParentID == nil || len(in.Trail) > 64 || len(in.Run) > 64 ||
		len(in.Title) > items.MaxTitle || in.Title != "" && in.Run == "" ||
		in.Fault != nil && (in.Action != "edit" || in.Trail != "" || utf8.RuneCountInString(*in.Fault) > maxFault) {
		return jobs.Job{}, 0, ErrSubmission
	}
	job := in.Request.Job(in.Kind, in.Provider)
	job.Model, job.ParentID, job.Action, job.OriginRef = in.Model, in.ParentID, in.Action, in.Trail
	job.Run, job.SetTitle = in.Run, in.Title
	if in.Fault != nil {
		job.OriginDetail = provenance.FixDetail(strings.TrimSpace(*in.Fault))
	}
	return job, repeat, nil
}

// Submit queues a submitted job as many times as it repeats, a clip it starts from as its last frame
// (media.ErrFrame where that can't be read) and a prompt's wildcards each as a job. They are one run.
func (s Service) Submit(ctx context.Context, a accounts.Account, job jobs.Job, repeat int) ([]jobs.Job, error) {
	if err := s.Media.Extend(ctx, a.ID, &job); err != nil {
		return nil, err
	}
	jobs := wildcardJobs(job, repeat)
	return jobs, s.Queue.AdmitBatch(ctx, a, jobs, nil)
}

// wildcardJobs repeats a job, or, where its prompt has {a|b|c} wildcards, makes one for each item it
// asks for with its own options. The job's seed also picks the options, so it repeats the run.
func wildcardJobs(job jobs.Job, repeat int) []jobs.Job {
	batch := slices.Repeat([]jobs.Job{job}, repeat)
	var request map[string]json.RawMessage
	_ = json.Unmarshal(job.Request, &request)
	var prompt string
	_ = json.Unmarshal(request["prompt"], &prompt)
	count, seed := repeat, rand.Uint64()
	_ = json.Unmarshal(request["n"], &count)
	seeded := json.Unmarshal(request["seed"], &seed) == nil
	// Admission refuses a count out of range.
	if count < 1 || count > settings.MaxImageCount {
		return batch
	}
	resolved := prompts.Wildcards(prompt, count, rand.New(rand.NewPCG(seed, 0)))
	if resolved[0] == prompt {
		return batch
	}
	// A shared run lists them as one from the start, before any has a result.
	if job.Run == "" {
		job.Run = "wildcards:" + crand.Text()
	}
	batch = slices.Repeat([]jobs.Job{job}, count)
	for i := range batch {
		request["prompt"], _ = json.Marshal(resolved[i])
		if _, ok := request["n"]; ok {
			request["n"] = json.RawMessage("1")
		}
		// Each image takes the seed it would have had in one batch.
		if seeded {
			request["seed"], _ = json.Marshal(seed + uint64(i))
		}
		batch[i].Request, _ = json.Marshal(request)
	}
	return batch
}
