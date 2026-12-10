package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"strings"

	"github.com/maxexcloo/studio/internal/store"
)

// Reuse describes a new run from gallery items: Run Again, Same Seed, Recreate On another model,
// Use as Reference and their bulk forms.
type Reuse struct {
	Prompt    *string                    `json:"prompt,omitempty"`
	Model     string                     `json:"model,omitempty"`
	Kind      string                     `json:"kind,omitempty"`
	Settings  map[string]json.RawMessage `json:"settings,omitempty"`
	Reference bool                       `json:"reference,omitempty"`
	SameSeed  bool                       `json:"sameSeed,omitempty"`
	Count     int                        `json:"count,omitempty"`
}

// MaxReuse caps the items one reuse request names.
const MaxReuse = 16

// ReusedProvider is the provider that makes a kind of media with a model: the cloud for Grok models.
func ReusedProvider(kind, model string) store.Provider {
	if strings.HasPrefix(model, "grok-imagine-"+kind) {
		return store.ProviderCloud
	}
	return store.ProviderRadiance
}

// ReuseJob builds the request for one item. The item's settings carry over only to the same
// model and kind; the seed carries over only for Same Seed. A count sets an image job's result
// count; without one the item's count carries over.
func ReuseJob(item store.Media, r Reuse) (store.Job, error) {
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
	if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 || model == "" {
		return store.Job{}, ErrInvalidJob
	}
	params := map[string]json.RawMessage{}
	if kind == item.Kind && model == item.Model {
		_ = json.Unmarshal(item.Params, &params)
		if params == nil {
			params = map[string]json.RawMessage{}
		}
	}
	if !r.SameSeed {
		delete(params, "seed")
	}
	delete(params, "referenceIds")
	delete(params, "referenceRoles")
	// A run follows the account's enhancement unless it asks for its own.
	delete(params, "enhance")
	maps.Copy(params, r.Settings)
	params["prompt"], _ = json.Marshal(prompt)
	var references []store.Reference
	if r.Reference {
		references = []store.Reference{{ID: item.ID}}
	}
	provider := ReusedProvider(kind, model)
	if r.Count > 0 {
		if kind == "image" && provider == store.ProviderRadiance {
			params["n"], _ = json.Marshal(r.Count)
		} else {
			delete(params, "n")
		}
	}
	raw, err := json.Marshal(params)
	action := "recreate"
	switch {
	case kind == "video" && item.Kind == "image":
		action = "animate"
	case r.Reference:
		action = "edit"
	}
	return store.Job{Kind: kind, Provider: provider, Model: model, Request: raw, References: references, ParentID: &item.ID, Action: action}, err
}

// Recreate queues reuse runs of the account's items in one batch, skipping those it can't run again,
// such as uploads with no prompt or model, unless it skips them all. A video run, or a cloud run,
// makes one result per job, so a count repeats the job.
func (q *Queue) Recreate(ctx context.Context, a store.Account, ids []int64, r Reuse) ([]store.Job, []int64, error) {
	if !store.ValidSelection(ids) || len(ids) > MaxReuse || r.Count < 0 || r.Count > 8 {
		return nil, nil, ErrInvalidJob
	}
	jobs, skipped := []store.Job{}, []int64{}
	for _, id := range ids {
		item, err := q.db.Media(ctx, a.ID, id)
		if err != nil {
			return nil, nil, err
		}
		if item.DeletedAt != nil {
			return nil, nil, sql.ErrNoRows
		}
		job, err := ReuseJob(item, r)
		if errors.Is(err, ErrInvalidJob) {
			skipped = append(skipped, id)
			continue
		}
		if err != nil {
			return nil, nil, err
		}
		repeat := 1
		if job.Route() != "image" {
			repeat = max(1, r.Count)
		}
		for range repeat {
			jobs = append(jobs, job)
		}
	}
	if len(jobs) == 0 {
		return nil, nil, ErrInvalidJob
	}
	return jobs, skipped, q.AdmitBatch(ctx, a, jobs, nil)
}
