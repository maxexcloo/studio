package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) queueState(w http.ResponseWriter, r *http.Request, session auth.Session) {
	state, err := a.DB.QueueState(r.Context(), session.Account.ID)
	if lookup(w, err) {
		plugin.JSON(w, 200, state)
	}
}

func (a API) pauseQueue(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Paused bool `json:"paused"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	state, err := a.Queue.Pause(r.Context(), session.Account.ID, form.Paused)
	if lookup(w, err) {
		plugin.JSON(w, 200, state)
	}
}

func (a API) cancelWaiting(w http.ResponseWriter, r *http.Request, session auth.Session) {
	jobs, err := a.Queue.CancelWaiting(r.Context(), session.Account.ID)
	if lookup(w, err) {
		plugin.JSON(w, 200, jobs)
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
		plugin.JSON(w, 200, data)
	}
}

func (a API) pauseGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.holdGroup(w, r, session, true)
}

func (a API) resumeGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.holdGroup(w, r, session, false)
}

func (a API) holdGroup(w http.ResponseWriter, r *http.Request, session auth.Session, paused bool) {
	group, ok := plugin.PathID(w, r, "group", "job group")
	if !ok {
		return
	}
	state, err := a.Queue.PauseGroup(r.Context(), session.Account.ID, group, paused)
	if lookup(w, err) {
		plugin.JSON(w, 200, state)
	}
}

func (a API) cancelGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.stopGroup(w, r, session, false)
}

func (a API) cancelWaitingGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.stopGroup(w, r, session, true)
}

func (a API) stopGroup(w http.ResponseWriter, r *http.Request, session auth.Session, waitingOnly bool) {
	group, ok := plugin.PathID(w, r, "group", "job group")
	if !ok {
		return
	}
	jobs, err := a.Queue.CancelGroup(r.Context(), session.Account.ID, group, waitingOnly)
	if lookup(w, err) {
		plugin.JSON(w, 200, jobs)
	}
}

func (a API) retryFailedGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	group, ok := plugin.PathID(w, r, "group", "job group")
	if !ok {
		return
	}
	outcomes, err := a.Queue.RetryFailed(r.Context(), session.Account, group)
	if lookup(w, err) {
		plugin.JSON(w, 202, outcomes)
	}
}

func (a API) clearFailedGroup(w http.ResponseWriter, r *http.Request, session auth.Session) {
	group, ok := plugin.PathID(w, r, "group", "job group")
	if ok {
		a.archiveFailed(w, r, session.Account.ID, group)
	}
}

type jobSelection struct {
	IDs []int64 `json:"ids"`
}

func (a API) selectedJobs(w http.ResponseWriter, r *http.Request) ([]int64, bool) {
	var form jobSelection
	if !plugin.Decode(w, r, &form) {
		return nil, false
	}
	if !store.ValidSelection(form.IDs) {
		plugin.Problem(w, 400, "Choose up to 100 unique job IDs")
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
		plugin.JSON(w, 202, outcomes)
	}
}

func (a API) retryFailed(w http.ResponseWriter, r *http.Request, session auth.Session) {
	outcomes, err := a.Queue.RetryFailed(r.Context(), session.Account, 0)
	if lookup(w, err) {
		plugin.JSON(w, 202, outcomes)
	}
}

func (a API) cancelJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ids, ok := a.selectedJobs(w, r)
	if !ok {
		return
	}
	jobs, err := a.Queue.CancelEach(r.Context(), session.Account.ID, ids)
	if lookup(w, err) {
		plugin.JSON(w, 200, jobs)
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
	if !plugin.Decode(w, r, &form) {
		return
	}
	if !lookup(w, a.Queue.Hold(r.Context(), form.Paused)) {
		return
	}
	state, err := a.DB.QueueState(r.Context(), session.Account.ID)
	if lookup(w, err) {
		plugin.JSON(w, 200, state)
	}
}

// adminJobs lists every account's open jobs for an administrator, or stops, retries or clears
// the chosen ones and lists what is left.
func (a API) adminJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if r.Method == http.MethodGet {
		jobs, err := a.DB.OpenJobs(r.Context(), session.Account.ID)
		if adminResult(w, err) {
			plugin.JSON(w, 200, jobs)
		}
		return
	}
	var form struct {
		Action string  `json:"action"`
		IDs    []int64 `json:"ids"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	jobs, err := a.Queue.Maintain(r.Context(), session.Account.ID, form.Action, form.IDs)
	if errors.Is(err, queue.ErrMaintainAction) {
		plugin.Problem(w, http.StatusBadRequest, err.Error())
		return
	}
	if adminResult(w, err) {
		plugin.JSON(w, 200, jobs)
	}
}

func (a API) retryJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.Queue.Retry(r.Context(), session.Account, n)
	if jobResult(w, err) {
		plugin.JSON(w, 202, job)
	}
}

func (a API) moveJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	var form struct {
		Position int `json:"position"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	job, err := a.Queue.Move(r.Context(), session.Account.ID, n, form.Position)
	if jobResult(w, err) {
		plugin.JSON(w, 200, job)
	}
}

// jobResult answers a refused job with its status and, for a request field, that field's path.
func jobResult(w http.ResponseWriter, err error) bool {
	status := 0
	switch {
	case errors.Is(err, queue.ErrJobState) || errors.Is(err, queue.ErrLinkedJob) || errors.Is(err, queue.ErrFinishing):
		status = 409
	case errors.Is(err, queue.ErrDailyLimit):
		status = 429
	case errors.Is(err, store.ErrForbidden) || errors.Is(err, store.ErrModelAccess) || errors.As(err, new(store.FeatureError)):
		status = 403
	case errors.Is(err, queue.ErrInvalidJob) || errors.Is(err, queue.ErrUnknownKind) || errors.Is(err, queue.ErrReference):
		status = 400
	case errors.Is(err, queue.ErrUpscaleUnavailable):
		status = 503
	default:
		return lookup(w, err)
	}
	body := map[string]string{"error": err.Error()}
	if field, ok := errors.AsType[queue.FieldError](err); ok {
		body["field"] = field.Field
	}
	plugin.JSON(w, status, body)
	return false
}

func (a API) recreateMedia(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		mediaSelection
		queue.Reuse
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	jobs, skipped, err := a.Queue.Recreate(r.Context(), session.Account, form.IDs, form.Reuse)
	if jobResult(w, err) {
		// Skipped are the items Studio can't run again, such as uploads with no prompt.
		plugin.JSON(w, 202, struct {
			Jobs    []store.Job `json:"jobs"`
			Skipped []int64     `json:"skipped"`
		}{jobs, skipped})
	}
}

func (a API) moreResults(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		Count  int     `json:"count"`
		Prompt *string `json:"prompt,omitempty"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if form.Count < 1 || form.Count > 4 || form.Prompt != nil && (strings.TrimSpace(*form.Prompt) == "" || len(*form.Prompt) > 16384) {
		plugin.Problem(w, 400, "Choose between one and four results and a valid prompt")
		return
	}
	ctx, account := r.Context(), session.Account.ID
	set := r.PathValue("set")
	items, err := a.DB.Gallery(ctx, account, store.GalleryFilter{Set: set}, nil, 1)
	if !lookup(w, err) {
		return
	}
	if len(items) == 0 {
		plugin.Problem(w, 404, "Set not found")
		return
	}
	job, err := queue.ReuseJob(items[0], queue.Reuse{Prompt: form.Prompt, Count: form.Count})
	if !jobResult(w, err) {
		return
	}
	job.ResultSet = set
	jobs := []store.Job{job}
	if job.Kind != "image" {
		for len(jobs) < form.Count {
			jobs = append(jobs, job)
		}
	}
	if jobResult(w, a.Queue.AdmitBatch(ctx, session.Account, jobs, nil)) {
		plugin.JSON(w, 202, jobs)
	}
}
