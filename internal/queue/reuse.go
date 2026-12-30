package queue

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Reuse describes a new run from gallery items: Run Again on any model, with the same seed or with
// the item as its reference, and their bulk forms.
type Reuse struct {
	Prompt  *string  `json:"prompt,omitempty"`
	Prompts []string `json:"prompts,omitempty"`
	Model   string   `json:"model,omitempty"`
	Kind    string   `json:"kind,omitempty"`
	// Settings change the item's, each one set replacing its own.
	Settings store.Settings `json:"settings,omitzero"`
	// LoRAs, when set, run in place of the item's, none when empty.
	LoRAs     *[]store.LoRA `json:"loras,omitempty"`
	Reference bool          `json:"reference,omitempty"`
	SameSeed  bool          `json:"sameSeed,omitempty"`
	Count     int           `json:"count,omitempty"`
	// Enhance names the Improve Prompt style the prompt is rewritten with, or "off".
	Enhance string `json:"enhance,omitempty"`
	// EnhanceAddOns are the Enhance add-ons (see store.AddOnGuides); unset is Follow Guides alone.
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty"`
	// Recipe runs Settings in place of the item's own, keeping only its negative prompt, references
	// and count.
	Recipe bool `json:"-"`
	// Change, when set, turns each item's prompt into the one that runs.
	Change func(prompt string) string `json:"-"`
	// History, when set, is the steps that led to a run's prompt; else admission says where it began.
	History func(prompt string) store.PromptHistory `json:"-"`
}

// MaxReuse caps the items one reuse request names.
const MaxReuse = 50

// SetCloud sets what names the kind of media a cloud model makes, empty for any other model, and
// the resolutions it takes, smallest first, none where it lists none.
func (q *Queue) SetCloud(kind func(model string) string, resolutions func(model string) []string) {
	q.cloudKind, q.cloudResolutions = kind, resolutions
}

// cloudMakes is the kind of media a cloud model makes, by its name for one only the cloud serves and
// else as the gateway lists it, "" for a local one.
func (q *Queue) cloudMakes(model string) string {
	if kind := radiance.HostedKind(model); kind != "" || q == nil || q.cloudKind == nil {
		return kind
	}
	return q.cloudKind(model)
}

// ProviderOf is the provider that makes a kind of media with a model: the cloud for one only it serves
// and those its gateway lists.
func (q *Queue) ProviderOf(kind, model string) store.Provider {
	if q.cloudMakes(model) == kind {
		return store.ProviderCloud
	}
	return store.ProviderRadiance
}

// ReuseJob builds the request for one item, which keeps the pictures and clips it was made from, as
// an edit or animated clip is nothing without its source. The item's settings carry over only to the
// same model; another of its kind takes its negative prompt, shape and length, fitted to that model,
// and another kind none of them. The seed carries over only for Same Seed. A count sets an image job's result
// count; without one the item's count carries over.
func (q *Queue) ReuseJob(ctx context.Context, item store.Media, r Reuse) (store.Job, error) {
	kind, model, prompt := item.Kind, item.Model, item.Prompt
	if r.Kind != "" {
		kind = r.Kind
	}
	if r.Model != "" {
		model = r.Model
	}
	if r.Prompt != nil {
		prompt = *r.Prompt
	}
	if r.Change != nil {
		prompt = r.Change(prompt)
	}
	if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 || model == "" {
		return store.Job{}, failures.ErrInvalidJob
	}
	in := store.JobInput{Prompt: prompt, Enhance: r.Enhance, EnhanceAddOns: r.EnhanceAddOns}
	switch {
	case kind != item.Kind:
	case r.Recipe:
		in.Negative, in.Seed, in.Count, in.References = item.Settings.Negative, item.Settings.Seed, item.Settings.Count, slices.Clone(item.Settings.References)
	case model == item.Model:
		in.Settings = item.Settings
		in.LoRAs, in.References = slices.Clone(item.Settings.LoRAs), slices.Clone(item.Settings.References)
	case !r.Reference:
		moved, err := q.moved(ctx, item.Settings, model)
		if err != nil {
			return store.Job{}, err
		}
		in.Settings = moved
	}
	if !r.SameSeed {
		in.Seed = nil
	}
	// The changes hold only the settings they set, so decoding them over the item's replaces those.
	changes, err := json.Marshal(r.Settings)
	if err != nil || json.Unmarshal(changes, &in.Settings) != nil {
		return store.Job{}, failures.ErrInvalidJob
	}
	if r.LoRAs != nil {
		in.LoRAs = slices.Clone(*r.LoRAs)
	}
	// A new size brings its own shape.
	if r.Settings.Size != "" && r.Settings.Aspect == "" {
		in.Aspect = ""
	}
	// A clip edited on a video model is its reference clip; anything else takes the kind's default role.
	if r.Reference && item.Kind == "video" && kind == "video" {
		in.References = []store.Reference{{ID: item.ID, Role: "video"}}
	} else if r.Reference {
		in.References = []store.Reference{{ID: item.ID}}
	}
	// The cloud makes one result a job, so Recreate repeats its job instead.
	provider := q.ProviderOf(kind, model)
	if r.Count > 0 {
		count := int64(r.Count)
		in.Count = &count
		if provider == store.ProviderCloud {
			in.Count = nil
		}
	}
	job := in.Job(kind, provider)
	action := "recreate"
	switch {
	case kind == "video" && item.Kind == "image":
		action = "animate"
	case r.Reference:
		action = "edit"
	}
	job.Model, job.ParentID, job.Action = model, &item.ID, action
	if r.History != nil {
		job.History = r.History(prompt).Against(in.Negative)
	}
	return job, nil
}

// moved are what an item's run on another model of its kind keeps of its settings, within what that
// model makes.
func (q *Queue) moved(ctx context.Context, was store.Settings, model string) (store.Settings, error) {
	out := store.Settings{Negative: was.Negative, Seed: was.Seed, Size: was.Size, Aspect: was.Aspect, Seconds: was.Seconds, References: slices.Clone(was.References)}
	card, _, err := jobrequest.KnownCard(ctx, q.db, model)
	if err != nil {
		return out, err
	}
	params := map[string]json.RawMessage{}
	if out.Size != "" {
		params["size"], _ = json.Marshal(out.Size)
		jobrequest.Resize(card, params)
		out.Size = ""
		_ = json.Unmarshal(params["size"], &out.Size)
	}
	if l := capability.LengthOf(card); l != nil && out.Seconds != nil {
		if frames := *out.Seconds * l.FPS; frames < float64(l.MinFrames)-1 || frames > float64(l.MaxFrames) {
			out.Seconds = nil
		}
	}
	return out, nil
}

// Recreate queues reuse runs of the account's items in one batch, skipping those it can't run again,
// such as uploads with no prompt or model and those whose source is deleted, unless it skips them all. A video run, or a cloud run,
// makes one result per job, so a count repeats the job.
func (q *Queue) Recreate(ctx context.Context, a store.Account, ids []int64, r Reuse) ([]store.Job, []int64, error) {
	if !store.ValidSelection(ids) || len(ids) > MaxReuse || r.Count < 0 || r.Count > store.MaxImageCount || len(r.Prompts) > store.MaxImageCount {
		return nil, nil, failures.ErrInvalidJob
	}
	jobs, skipped, none := []store.Job{}, []int64{}, failures.ErrInvalidJob
	for _, id := range ids {
		item, err := q.db.Media(ctx, a.ID, id)
		if err != nil {
			return nil, nil, err
		}
		if !r.Reference && (r.Kind == "" || r.Kind == item.Kind) && len(r.Settings.References) == 0 {
			if err := jobrequest.SourceKept(ctx, q.db, a.ID, item); errors.Is(err, failures.ErrSourceGone) {
				skipped, none = append(skipped, id), err
				continue
			} else if err != nil {
				return nil, nil, err
			}
		}
		runs := []Reuse{r}
		if len(r.Prompts) > 0 {
			runs = nil
			for _, p := range r.Prompts {
				if p = strings.TrimSpace(p); p == "" {
					continue
				}
				each := r
				each.Prompt, each.Prompts, each.Count = &p, nil, max(1, r.Count)
				runs = append(runs, each)
			}
		}
		before := len(jobs)
		for _, run := range runs {
			job, err := q.ReuseJob(ctx, item, run)
			if errors.Is(err, failures.ErrInvalidJob) {
				continue
			}
			if err != nil {
				return nil, nil, err
			}
			repeat := 1
			if job.Route() != "image" {
				repeat = max(1, run.Count)
			}
			for range repeat {
				jobs = append(jobs, job)
			}
		}
		if len(jobs) == before {
			skipped = append(skipped, id)
		}
	}
	if len(jobs) == 0 {
		return nil, nil, none
	}
	return jobs, skipped, q.AdmitBatch(ctx, a, jobs, nil)
}
