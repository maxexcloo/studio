package httpapi

import (
	"errors"
	"net/http"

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

func (a API) retryFailed(w http.ResponseWriter, r *http.Request, session auth.Session) {
	outcomes, err := a.Queue.RetryFailed(r.Context(), session.Account, 0)
	if lookup(w, err) {
		plugin.JSON(w, 202, outcomes)
	}
}

func (a API) stopAll(w http.ResponseWriter, r *http.Request, session auth.Session) {
	jobs, err := a.Queue.StopAll(r.Context(), session.Account)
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

// pausedModels lists the models paused after repeated failures for an administrator, or resumes
// the one named and lists what is left.
func (a API) pausedModels(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return
	}
	if r.Method == http.MethodDelete {
		var form struct {
			Model string `json:"model"`
		}
		if !plugin.Decode(w, r, &form) || !lookup(w, a.Queue.ResumeModel(r.Context(), form.Model)) {
			return
		}
	}
	plugin.JSON(w, 200, a.Queue.Paused())
}

// serviceKinds are the kinds of job each Radiance service that an administrator pauses and stops runs.
var serviceKinds = map[string]string{"images": "image", "videos": "video"}

// serviceKind is the kind of job the named Radiance service runs, for an administrator.
func serviceKind(w http.ResponseWriter, r *http.Request, session auth.Session) (string, bool) {
	if session.Account.Role != store.Administrator {
		adminResult(w, store.ErrForbidden)
		return "", false
	}
	kind, ok := serviceKinds[r.PathValue("service")]
	if !ok {
		plugin.Problem(w, http.StatusNotFound, "Choose the images or videos service")
	}
	return kind, ok
}

func (a API) pauseService(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.holdService(w, r, session, true)
}

func (a API) resumeService(w http.ResponseWriter, r *http.Request, session auth.Session) {
	a.holdService(w, r, session, false)
}

func (a API) holdService(w http.ResponseWriter, r *http.Request, session auth.Session, paused bool) {
	kind, ok := serviceKind(w, r, session)
	if ok && lookup(w, a.Queue.PauseService(r.Context(), kind, paused)) {
		w.WriteHeader(http.StatusNoContent)
	}
}

// stopService stops the work running on a Radiance service and returns what it stopped.
func (a API) stopService(w http.ResponseWriter, r *http.Request, session auth.Session) {
	kind, ok := serviceKind(w, r, session)
	if !ok {
		return
	}
	jobs, err := a.Queue.StopService(r.Context(), kind)
	if lookup(w, err) {
		plugin.JSON(w, 200, jobs)
	}
}

// adminJobs lists every account's open jobs for an administrator, or stops, retries or clears
// the chosen ones and lists what is left.
func (a API) adminJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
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
	if lookup(w, err) {
		plugin.JSON(w, 202, job)
	}
}

// runLocally makes a failed cloud video again on a local video model, which the queue picks.
func (a API) runLocally(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.Queue.RunLocally(r.Context(), session.Account, n)
	if lookup(w, err) {
		plugin.JSON(w, 202, job)
	}
}

func (a API) retrySmaller(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	job, err := a.Queue.RetrySmaller(r.Context(), session.Account, n)
	if lookup(w, err) {
		plugin.JSON(w, 202, job)
	}
}

func (a API) moveJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var form struct {
		IDs      []int64 `json:"ids"`
		Position int     `json:"position"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if len(form.IDs) == 0 || len(form.IDs) > 100 {
		plugin.Problem(w, 400, "Choose up to 100 waiting jobs to move")
		return
	}
	waiting, err := a.Queue.Move(r.Context(), session.Account.ID, form.IDs, form.Position)
	if lookup(w, err) {
		plugin.JSON(w, 200, waiting)
	}
}

// setGroupSpeed sets how one group's waiting jobs share Radiance's cards.
func (a API) setGroupSpeed(w http.ResponseWriter, r *http.Request, session auth.Session) {
	group, ok := plugin.PathID(w, r, "group", "job group")
	if !ok {
		return
	}
	var form struct {
		Speed string `json:"speed"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	speed, ok := store.SpeedOf(form.Speed)
	if !ok {
		plugin.Problem(w, http.StatusBadRequest, "Choose automatic, full-speed or side-by-side")
		return
	}
	jobs, err := a.Queue.SetGroupSpeed(r.Context(), session.Account.ID, group, speed)
	if lookup(w, err) {
		plugin.JSON(w, 200, jobs)
	}
}
