package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

func (a API) queueState(ctx context.Context, account accounts.Account, _ plugin.None) (jobs.QueueState, error) {
	state, err := a.DB.Jobs.QueueState(ctx, account.ID)
	return state, core.ItemError(err)
}

type pauseForm struct {
	Paused bool `json:"paused"`
}

func (a API) pauseQueue(ctx context.Context, account accounts.Account, in pauseForm) (jobs.QueueState, error) {
	state, err := a.Queue.Pause(ctx, account.ID, in.Paused)
	return state, core.ItemError(err)
}

// groupID names a group of jobs, or with 0 every one.
type groupID struct {
	Group int64 `json:"-" path:"group" label:"job group"`
}

func (a API) clearFailed(ctx context.Context, account accounts.Account, _ plugin.None) (jobs.Cleared, error) {
	return a.clearFailedGroup(ctx, account, groupID{})
}

func (a API) clearFailedGroup(ctx context.Context, account accounts.Account, in groupID) (jobs.Cleared, error) {
	n, err := a.DB.Jobs.ArchiveFailed(ctx, account.ID, in.Group)
	if err != nil {
		return jobs.Cleared{}, core.ItemError(err)
	}
	cleared := jobs.Cleared{Cleared: n}
	jobs.QueueCleared.Publish(a.Events.Publish, account.ID, cleared)
	return cleared, nil
}

func (a API) pauseGroup(ctx context.Context, account accounts.Account, in groupID) (jobs.QueueState, error) {
	state, err := a.Queue.PauseGroup(ctx, account.ID, in.Group, true)
	return state, core.ItemError(err)
}

func (a API) resumeGroup(ctx context.Context, account accounts.Account, in groupID) (jobs.QueueState, error) {
	state, err := a.Queue.PauseGroup(ctx, account.ID, in.Group, false)
	return state, core.ItemError(err)
}

func (a API) cancelGroup(ctx context.Context, account accounts.Account, in groupID) ([]jobs.Job, error) {
	jobs, err := a.Queue.CancelGroup(ctx, account.ID, in.Group, false)
	return jobs, core.ItemError(err)
}

func (a API) cancelWaitingGroup(ctx context.Context, account accounts.Account, in groupID) ([]jobs.Job, error) {
	jobs, err := a.Queue.CancelGroup(ctx, account.ID, in.Group, true)
	return jobs, core.ItemError(err)
}

func (a API) retryFailed(ctx context.Context, account accounts.Account, _ plugin.None) ([]queue.RetryOutcome, error) {
	return a.retryFailedGroup(ctx, account, groupID{})
}

func (a API) retryFailedGroup(ctx context.Context, account accounts.Account, in groupID) ([]queue.RetryOutcome, error) {
	outcomes, err := a.Queue.RetryFailed(ctx, account, in.Group)
	return outcomes, core.ItemError(err)
}

type heldForm struct {
	groupID
	Switch bool `json:"switch"`
}

// retryHeld runs a run's held models again, on the closest working model when asked to switch.
func (a API) retryHeld(ctx context.Context, account accounts.Account, in heldForm) ([]queue.RetryOutcome, error) {
	outcomes, err := a.Queue.RetryHeld(ctx, account, in.Group, in.Switch)
	return outcomes, core.ItemError(err)
}

func (a API) stopAll(ctx context.Context, account accounts.Account, _ plugin.None) ([]jobs.Job, error) {
	jobs, err := a.Queue.StopAll(ctx, account)
	return jobs, core.ItemError(err)
}

func (a API) holdQueue(ctx context.Context, account accounts.Account, in pauseForm) (jobs.QueueState, error) {
	if err := core.Administrators(account); err != nil {
		return jobs.QueueState{}, err
	}
	if err := a.Queue.Hold(ctx, in.Paused); err != nil {
		return jobs.QueueState{}, core.ItemError(err)
	}
	return a.queueState(ctx, account, plugin.None{})
}

// holdDream pauses or resumes Dream for every account, for an administrator.
func (a API) holdDream(ctx context.Context, account accounts.Account, in pauseForm) (jobs.QueueState, error) {
	if err := core.Administrators(account); err != nil {
		return jobs.QueueState{}, err
	}
	if _, on := a.Plugins["dream"]; !on {
		return jobs.QueueState{}, plugin.Refuse(http.StatusNotFound, "Dream is off")
	}
	if err := a.Queue.HoldDream(ctx, in.Paused); err != nil {
		return jobs.QueueState{}, core.ItemError(err)
	}
	return a.queueState(ctx, account, plugin.None{})
}

// pausedModels lists the models paused after repeated failures for an administrator.
func (a API) pausedModels(_ context.Context, account accounts.Account, _ plugin.None) ([]queue.PausedModel, error) {
	if err := core.Administrators(account); err != nil {
		return nil, err
	}
	return a.Queue.Paused(), nil
}

type modelForm struct {
	Model string `json:"model"`
}

// resumeModel resumes a paused model and lists what is left.
func (a API) resumeModel(ctx context.Context, account accounts.Account, in modelForm) ([]queue.PausedModel, error) {
	if err := core.Administrators(account); err != nil {
		return nil, err
	}
	if err := a.Queue.ResumeModel(ctx, in.Model); err != nil {
		return nil, core.ItemError(err)
	}
	return a.Queue.Paused(), nil
}

// serviceKinds are the kinds of job each Radiance service that an administrator pauses and stops runs.
var serviceKinds = map[string]string{"images": "image", "videos": "video"}

type serviceName struct {
	Service string `json:"-" path:"service"`
}

// serviceKind is the kind of job the named Radiance service runs, for an administrator.
func serviceKind(account accounts.Account, in serviceName) (string, error) {
	if err := core.Administrators(account); err != nil {
		return "", err
	}
	kind, ok := serviceKinds[in.Service]
	if !ok {
		return "", plugin.Refuse(http.StatusNotFound, "Choose the images or videos service")
	}
	return kind, nil
}

func (a API) pauseService(ctx context.Context, account accounts.Account, in serviceName) (plugin.None, error) {
	return a.holdService(ctx, account, in, true)
}

func (a API) resumeService(ctx context.Context, account accounts.Account, in serviceName) (plugin.None, error) {
	return a.holdService(ctx, account, in, false)
}

func (a API) holdService(ctx context.Context, account accounts.Account, in serviceName, paused bool) (plugin.None, error) {
	kind, err := serviceKind(account, in)
	if err != nil {
		return plugin.None{}, err
	}
	return plugin.None{}, core.ItemError(a.Queue.PauseService(ctx, kind, paused))
}

// stopService stops the work running on a Radiance service and returns what it stopped.
func (a API) stopService(ctx context.Context, account accounts.Account, in serviceName) ([]jobs.Job, error) {
	kind, err := serviceKind(account, in)
	if err != nil {
		return nil, err
	}
	jobs, err := a.Queue.StopService(ctx, kind)
	return jobs, core.ItemError(err)
}

// openJobs lists every account's open jobs for an administrator.
func (a API) openJobs(ctx context.Context, account accounts.Account, _ plugin.None) ([]jobs.AccountJob, error) {
	jobs, err := a.DB.Jobs.OpenJobs(ctx, account.ID)
	return jobs, core.AdminError(err)
}

type maintainForm struct {
	Action string  `json:"action"`
	IDs    []int64 `json:"ids"`
}

// maintainJobs stops, retries or clears the chosen ones and lists what is left.
func (a API) maintainJobs(ctx context.Context, account accounts.Account, in maintainForm) ([]jobs.AccountJob, error) {
	jobs, err := a.Queue.Maintain(ctx, account.ID, in.Action, in.IDs)
	if errors.Is(err, queue.ErrMaintainAction) {
		err = plugin.ToolError{Message: err.Error()}
	}
	return jobs, core.AdminError(err)
}

func (a API) retryJob(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.Queue.Retry(ctx, account, in.ID)
	return job, core.ItemError(err)
}

// runLocally makes a failed cloud video again on a local video model, which the queue picks.
func (a API) runLocally(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.Queue.RunLocally(ctx, account, in.ID)
	return job, core.ItemError(err)
}

func (a API) retrySmaller(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.Queue.RetrySmaller(ctx, account, in.ID)
	return job, core.ItemError(err)
}

type moveForm struct {
	IDs      []int64 `json:"ids"`
	Position int     `json:"position"`
}

func (a API) moveJobs(ctx context.Context, account accounts.Account, in moveForm) ([]jobs.Job, error) {
	if len(in.IDs) == 0 {
		return nil, plugin.ToolError{Message: "Choose waiting jobs to move"}
	}
	waiting, err := a.Queue.Move(ctx, account.ID, in.IDs, in.Position)
	return waiting, core.ItemError(err)
}

type speedForm struct {
	groupID
	Speed string `json:"speed"`
}

// setGroupSpeed sets how one group's waiting jobs share Radiance's cards.
func (a API) setGroupSpeed(ctx context.Context, account accounts.Account, in speedForm) ([]jobs.Job, error) {
	speed, ok := jobs.SpeedOf(in.Speed)
	if !ok {
		return nil, plugin.ToolError{Message: "Choose automatic, full-speed or side-by-side"}
	}
	jobs, err := a.Queue.SetGroupSpeed(ctx, account.ID, in.Group, speed)
	return jobs, core.ItemError(err)
}
