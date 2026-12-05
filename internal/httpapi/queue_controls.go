package httpapi

import (
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) queueState(w http.ResponseWriter, r *http.Request, session auth.Session) {
	state, err := a.DB.QueueState(r.Context(), session.Account.ID)
	if lookup(w, err) {
		send(w, 200, state)
	}
}

func (a API) pauseQueue(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Paused bool `json:"paused"`
	}
	if !decode(w, r, &form) {
		return
	}
	state, err := a.Queue.Pause(r.Context(), session.Account.ID, form.Paused)
	if lookup(w, err) {
		send(w, 200, state)
	}
}

func (a API) cancelWaiting(w http.ResponseWriter, r *http.Request, session auth.Session) {
	jobs, err := a.Queue.CancelWaiting(r.Context(), session.Account.ID)
	if lookup(w, err) {
		send(w, 200, jobs)
	}
}

func (a API) clearFailed(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.archiveFailed(w, r, session.Account.ID, 0)
}

func (a API) archiveFailed(w http.ResponseWriter, r *http.Request, account, group int64) {
	n, err := a.DB.ArchiveFailed(r.Context(), account, group)
	if lookup(w, err) {
		data := map[string]int64{"cleared": n}
		a.Events.Publish(account, "queue.cleared", data)
		send(w, 200, data)
	}
}

func groupID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	n, err := positive(r.PathValue("group"))
	if err != nil {
		problem(w, http.StatusNotFound, "Job group not found")
	}
	return n, err == nil
}

func (a API) pauseGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.holdGroup(w, r, session, true)
}

func (a API) resumeGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.holdGroup(w, r, session, false)
}

func (a API) holdGroup(w http.ResponseWriter, r *http.Request, session auth.Session, paused bool) {
	group, ok := groupID(w, r)
	if !ok {
		return
	}
	state, err := a.Queue.PauseGroup(r.Context(), session.Account.ID, group, paused)
	if lookup(w, err) {
		send(w, 200, state)
	}
}

func (a API) cancelGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.stopGroup(w, r, session, false)
}

func (a API) cancelWaitingGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.stopGroup(w, r, session, true)
}

func (a API) stopGroup(w http.ResponseWriter, r *http.Request, session auth.Session, waitingOnly bool) {
	group, ok := groupID(w, r)
	if !ok {
		return
	}
	jobs, err := a.Queue.CancelGroup(r.Context(), session.Account.ID, group, waitingOnly)
	if lookup(w, err) {
		send(w, 200, jobs)
	}
}

func (a API) retryFailedGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	group, ok := groupID(w, r)
	if !ok {
		return
	}
	outcomes, err := a.Queue.RetryFailed(r.Context(), session.Account, group)
	if lookup(w, err) {
		send(w, 202, outcomes)
	}
}

func (a API) clearFailedGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	group, ok := groupID(w, r)
	if ok {
		a.archiveFailed(w, r, session.Account.ID, group)
	}
}

type jobSelection struct {
	IDs []int64 `json:"ids"`
}

func (a API) selectedJobs(w http.ResponseWriter, r *http.Request) ([]int64, bool) {
	var form jobSelection
	if !decode(w, r, &form) {
		return nil, false
	}
	if !store.ValidSelection(form.IDs) {
		problem(w, 400, "Choose up to 100 unique job IDs")
		return nil, false
	}
	return form.IDs, true
}

func (a API) retryJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ids, ok := a.selectedJobs(w, r)
	if !ok {
		return
	}
	outcomes, err := a.Queue.RetryEach(r.Context(), session.Account, ids)
	if lookup(w, err) {
		send(w, 202, outcomes)
	}
}

func (a API) retryFailed(w http.ResponseWriter, r *http.Request, session auth.Session) {
	outcomes, err := a.Queue.RetryFailed(r.Context(), session.Account, 0)
	if lookup(w, err) {
		send(w, 202, outcomes)
	}
}

func (a API) cancelJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ids, ok := a.selectedJobs(w, r)
	if !ok {
		return
	}
	jobs, err := a.Queue.CancelEach(r.Context(), session.Account.ID, ids)
	if lookup(w, err) {
		send(w, 200, jobs)
	}
}

func (a API) holdQueue(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return
	}
	var form struct {
		Paused bool `json:"paused"`
	}
	if !decode(w, r, &form) {
		return
	}
	if !lookup(w, a.Queue.Hold(r.Context(), form.Paused)) {
		return
	}
	state, err := a.DB.QueueState(r.Context(), session.Account.ID)
	if lookup(w, err) {
		send(w, 200, state)
	}
}

func (a API) retryJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	job, err := a.Queue.Retry(r.Context(), session.Account, n)
	if jobResult(w, err) {
		send(w, 202, job)
	}
}

func (a API) moveJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	var form struct {
		Position int `json:"position"`
	}
	if !decode(w, r, &form) {
		return
	}
	job, err := a.Queue.Move(r.Context(), session.Account.ID, n, form.Position)
	if jobResult(w, err) {
		send(w, 200, job)
	}
}

func jobResult(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, queue.ErrJobState) || errors.Is(err, queue.ErrLinkedJob):
		problem(w, 409, err.Error())
	case errors.Is(err, queue.ErrDailyLimit):
		problem(w, 429, err.Error())
	case errors.Is(err, store.ErrForbidden) || errors.Is(err, store.ErrModelAccess) || errors.Is(err, queue.ErrAdapterAccess):
		problem(w, 403, err.Error())
	case errors.Is(err, queue.ErrInvalidJob) || errors.Is(err, queue.ErrUnknownKind) || errors.Is(err, queue.ErrReference):
		problem(w, 400, err.Error())
	default:
		return lookup(w, err)
	}
	return false
}

func (a API) recreateMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		mediaSelection
		Prompt    *string                    `json:"prompt,omitempty"`
		Model     string                     `json:"model,omitempty"`
		Kind      string                     `json:"kind,omitempty"`
		Settings  map[string]json.RawMessage `json:"settings,omitempty"`
		Reference bool                       `json:"reference,omitempty"`
	}
	if !decode(w, r, &form) {
		return
	}
	if !store.ValidSelection(form.IDs) || len(form.IDs) > 16 || form.Prompt != nil && len(*form.Prompt) > 16384 {
		problem(w, 400, "Choose up to 16 unique media IDs and a valid prompt")
		return
	}
	jobs := make([]store.Job, 0, len(form.IDs))
	for _, id := range form.IDs {
		item, err := a.DB.Media(r.Context(), session.Account.ID, id)
		if !lookup(w, err) {
			return
		}
		if item.DeletedAt != nil {
			problem(w, 404, "Item not found")
			return
		}
		params := map[string]json.RawMessage{}
		kind, model, prompt := item.Kind, item.Model, item.Prompt
		if form.Kind != "" {
			kind = form.Kind
		}
		if form.Model != "" {
			model = form.Model
		}
		if form.Prompt != nil {
			prompt = *form.Prompt
		}
		if kind == item.Kind && model == item.Model {
			_ = json.Unmarshal(item.Params, &params)
		}
		if params == nil {
			params = map[string]json.RawMessage{}
		}
		delete(params, "seed")
		delete(params, "referenceIds")
		maps.Copy(params, form.Settings)
		params["prompt"], _ = json.Marshal(prompt)
		if form.Reference {
			params["referenceIds"], _ = json.Marshal([]int64{item.ID})
		}
		kind = reusedJobKind(kind, model)
		raw, err := json.Marshal(params)
		if !lookup(w, err) {
			return
		}
		jobs = append(jobs, store.Job{Kind: kind, Model: model, Request: raw, ParentID: &item.ID})
	}
	err := a.Queue.AdmitBatch(r.Context(), session.Account, jobs, nil)
	if jobResult(w, err) {
		send(w, 202, jobs)
	}
}

func (a API) moreResults(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Count  int     `json:"count"`
		Prompt *string `json:"prompt,omitempty"`
	}
	if !decode(w, r, &form) {
		return
	}
	if form.Count < 1 || form.Count > 4 || form.Prompt != nil && (strings.TrimSpace(*form.Prompt) == "" || len(*form.Prompt) > 16384) {
		problem(w, 400, "Choose between one and four results and a valid prompt")
		return
	}
	ctx, account := r.Context(), session.Account.ID
	set := r.PathValue("set")
	items, err := a.DB.Gallery(ctx, account, store.GalleryFilter{Set: set}, nil, 1)
	if !lookup(w, err) {
		return
	}
	if len(items) == 0 {
		problem(w, 404, "Set not found")
		return
	}
	item := items[0]
	params := map[string]json.RawMessage{}
	_ = json.Unmarshal(item.Params, &params)
	if params == nil {
		params = map[string]json.RawMessage{}
	}
	delete(params, "seed")
	delete(params, "referenceIds")
	prompt := item.Prompt
	if form.Prompt != nil {
		prompt = *form.Prompt
	}
	params["prompt"], _ = json.Marshal(prompt)
	kind := reusedJobKind(item.Kind, item.Model)
	count := form.Count
	if kind == "image" {
		params["n"], _ = json.Marshal(count)
		count = 1
	} else {
		delete(params, "n")
	}
	raw, err := json.Marshal(params)
	if !lookup(w, err) {
		return
	}
	jobs := make([]store.Job, count)
	for i := range jobs {
		jobs[i] = store.Job{Kind: kind, Model: item.Model, Request: raw, ParentID: &item.ID, ResultSet: set}
	}
	if jobResult(w, a.Queue.AdmitBatch(ctx, session.Account, jobs, nil)) {
		send(w, 202, jobs)
	}
}

func reusedJobKind(kind, model string) string {
	if strings.HasPrefix(model, "grok-imagine-"+kind) {
		return "cloud." + kind
	}
	return kind
}
