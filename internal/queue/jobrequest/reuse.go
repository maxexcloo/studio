package jobrequest

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Reuse describes a new run from gallery items: Run Again on any model, with the same seed or with
// the item as its reference, and their bulk forms.
type Reuse struct {
	Prompt  *string  `json:"prompt,omitempty"`
	Prompts []string `json:"prompts,omitempty"`
	Model   string   `json:"model,omitempty"`
	Kind    string   `json:"kind,omitempty"`
	// Settings change the item's, each one set replacing its own.
	Settings provenance.Settings `json:"settings,omitzero"`
	// LoRAs, when set, run in place of the item's, none when empty.
	LoRAs     *[]provenance.LoRA `json:"loras,omitempty"`
	Reference bool               `json:"reference,omitempty"`
	SameSeed  bool               `json:"sameSeed,omitempty"`
	Count     int                `json:"count,omitempty"`
	// Enhance names the Improve Prompt style the prompt is rewritten with, or "off".
	Enhance string `json:"enhance,omitempty"`
	// EnhanceAddOns are the Enhance add-ons (see settings.AddOnGuides); unset is Follow Guides alone.
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty"`
	// SetAside are the words Taste always includes that the request goes against, beside those an item's own
	// prompt was asked without.
	SetAside []string `json:"-"`
	// Recipe runs Settings in place of the item's own, keeping only its negative prompt, references
	// and count.
	Recipe bool `json:"-"`
	// Change, when set, turns each item's prompt into the one that runs.
	Change func(prompt string) string `json:"-"`
	// Moved, when set, is the Enhance level of an item run on another model where Enhance names none.
	Moved func(item items.Media) (string, error) `json:"-"`
	// History, when set, is the steps that led to a run's prompt; else admission says where it began.
	History func(prompt string) provenance.PromptHistory `json:"-"`
}

// MaxReuse caps the items one reuse request names.
const MaxReuse = 50

// Reuser builds the requests that run gallery items again. It reads the database, and which provider
// makes a kind of media with a model.
type Reuser struct {
	db         *store.Store
	providerOf func(kind, model string) provenance.Provider
}

func NewReuser(db *store.Store, providerOf func(kind, model string) provenance.Provider) Reuser {
	return Reuser{db, providerOf}
}

// Job builds the request for one item, which keeps the pictures and clips it was made from, as
// an edit or animated clip is nothing without its source. The item's settings carry over only to the
// same model; another of its kind takes its negative prompt, shape and length, fitted to that model,
// and another kind none of them. The seed carries over only for Same Seed. A count sets an image job's result
// count; without one the item's count carries over.
func (u Reuser) Job(ctx context.Context, item items.Media, r Reuse) (jobs.Job, error) {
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
		return jobs.Job{}, failures.ErrInvalidJob
	}
	in := jobs.JobInput{Prompt: prompt, Enhance: r.Enhance, EnhanceAddOns: r.EnhanceAddOns}
	if r.Moved != nil && r.Enhance == "" && model != item.Model {
		var err error
		if in.Enhance, err = r.Moved(item); err != nil {
			return jobs.Job{}, err
		}
	}
	switch {
	case kind != item.Kind:
	case r.Recipe:
		in.Negative, in.Seed, in.Count, in.References = item.Settings.Negative, item.Settings.Seed, item.Settings.Count, slices.Clone(item.Settings.References)
	case model == item.Model:
		in.Settings = item.Settings
		in.LoRAs, in.References = slices.Clone(item.Settings.LoRAs), slices.Clone(item.Settings.References)
	case !r.Reference:
		moved, err := u.moved(ctx, item.Settings, model)
		if err != nil {
			return jobs.Job{}, err
		}
		in.Settings = moved
	}
	if !r.SameSeed {
		in.Seed = nil
	}
	// The changes hold only the settings they set, so decoding them over the item's replaces those.
	changes, err := json.Marshal(r.Settings)
	if err != nil || json.Unmarshal(changes, &in.Settings) != nil {
		return jobs.Job{}, failures.ErrInvalidJob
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
		in.References = []provenance.Reference{{ID: item.ID, Role: "video"}}
	} else if r.Reference {
		in.References = []provenance.Reference{{ID: item.ID}}
	}
	// The cloud makes one result a job, so Recreate repeats its job instead.
	provider := u.providerOf(kind, model)
	if r.Count > 0 {
		count := int64(r.Count)
		in.Count = &count
		if provider == provenance.ProviderCloud {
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
	job.SetAside = slices.Clone(r.SetAside)
	if item.JobID != nil && (r.Prompt == nil || *r.Prompt == item.Prompt) {
		aside, err := u.db.Jobs.SetAside(ctx, item.ID)
		if err != nil {
			return jobs.Job{}, err
		}
		for _, word := range aside {
			if !slices.Contains(job.SetAside, word) {
				job.SetAside = append(job.SetAside, word)
			}
		}
	}
	if r.History != nil {
		job.History = r.History(prompt).Against(in.Negative)
	}
	return job, nil
}

// moved are what an item's run on another model of its kind keeps of its settings, within what that
// model makes.
func (u Reuser) moved(ctx context.Context, was provenance.Settings, model string) (provenance.Settings, error) {
	out := provenance.Settings{Negative: was.Negative, Seed: was.Seed, Size: was.Size, Aspect: was.Aspect, Seconds: was.Seconds, References: slices.Clone(was.References)}
	card, _, err := KnownCard(ctx, u.db, model)
	if err != nil {
		return out, err
	}
	params := map[string]json.RawMessage{}
	if out.Size != "" {
		params["size"], _ = json.Marshal(out.Size)
		Resize(card, params)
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

// Jobs are the reuse runs of the account's items, skipping those it can't run again,
// such as uploads with no prompt or model and those whose source is deleted, unless it skips them all. A video run, or a cloud run,
// makes one result per job, so a count repeats the job.
func (u Reuser) Jobs(ctx context.Context, a accounts.Account, ids []int64, r Reuse) ([]jobs.Job, []int64, error) {
	if !items.ValidSelection(ids) || len(ids) > MaxReuse || r.Count < 0 || r.Count > settings.MaxImageCount || len(r.Prompts) > settings.MaxImageCount {
		return nil, nil, failures.ErrInvalidJob
	}
	jobs, skipped, none := []jobs.Job{}, []int64{}, failures.ErrInvalidJob
	for _, id := range ids {
		item, err := u.db.Items.Media(ctx, a.ID, id)
		if err != nil {
			return nil, nil, err
		}
		if !r.Reference && (r.Kind == "" || r.Kind == item.Kind) && len(r.Settings.References) == 0 {
			if err := SourceKept(ctx, u.db, a.ID, item); errors.Is(err, failures.ErrSourceGone) {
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
			job, err := u.Job(ctx, item, run)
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
	return jobs, skipped, nil
}
