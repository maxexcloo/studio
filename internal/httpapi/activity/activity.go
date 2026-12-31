// Package activity is the work an account has under way and what became of it: its jobs, their previews and
// settings, its queue and groups, and the services that run them, as routes for the web app and as tools for Chat
// and MCP. An administrator's controls over everyone's work are here too: holding the queue, a service or Dream,
// letting a paused model go on, and Unfinished Items. Chat and MCP hold a service and let a model go on through
// monitoring's maintenance tool. The rules for what runs, waits and is retried are internal/queue's.
//
// This and monitoring look alike, as both show jobs and services. Here people see how work they are waiting for
// is going, and change it; there an administrator sees how well Radiance, its cards and Studio itself run, and
// what they cost. Asking for work is generate's.
package activity

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// API is the part of Studio's API for work under way.
type API struct {
	DB       *store.Store
	Events   *events.Hub
	Queue    *queue.Queue
	Radiance *radiance.Client
	// Cloud and Dream say whether each plugin is on.
	Cloud, Dream bool
}

// Routes are an account's jobs, its queue and groups, the services, then an administrator's controls.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/jobs", Handler: plugin.Handle(a.listJobs)},
		{Pattern: "GET /api/jobs/{id}", Handler: plugin.Handle(a.job)},
		{Pattern: "GET /api/jobs/{id}/history", Handler: plugin.Handle(a.jobHistory)},
		{Pattern: "GET /api/jobs/{id}/settings", Handler: plugin.Handle(a.jobSettings)},
		{Pattern: "GET /api/jobs/{id}/previews/{index}", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.preview)},
		{Pattern: "DELETE /api/jobs/{id}", Handler: plugin.HandleStatus(http.StatusAccepted, a.cancelJob)},
		{Pattern: "POST /api/jobs/{id}/retry", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryJob)},
		{Pattern: "POST /api/jobs/{id}/local", Handler: plugin.HandleStatus(http.StatusAccepted, a.runLocally)},
		{Pattern: "POST /api/jobs/{id}/smaller", Handler: plugin.HandleStatus(http.StatusAccepted, a.retrySmaller)},
		{Pattern: "GET /api/queue", Handler: plugin.Handle(a.queueState)},
		{Pattern: "PUT /api/queue", Handler: plugin.Handle(a.pauseQueue)},
		{Pattern: "DELETE /api/queue/failed", Handler: plugin.Handle(a.clearFailed)},
		{Pattern: "POST /api/queue/retry-failed", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryFailed)},
		{Pattern: "POST /api/queue/cancel", Handler: plugin.Handle(a.stopAll)},
		{Pattern: "PATCH /api/queue/position", Handler: plugin.Handle(a.moveJobs)},
		{Pattern: "POST /api/queue/groups/{group}/pause", Handler: plugin.Handle(a.pauseGroup)},
		{Pattern: "POST /api/queue/groups/{group}/resume", Handler: plugin.Handle(a.resumeGroup)},
		{Pattern: "POST /api/queue/groups/{group}/cancel", Handler: plugin.Handle(a.cancelGroup)},
		{Pattern: "POST /api/queue/groups/{group}/cancel-waiting", Handler: plugin.Handle(a.cancelWaitingGroup)},
		{Pattern: "POST /api/queue/groups/{group}/retry-failed", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryFailedGroup)},
		{Pattern: "POST /api/queue/groups/{group}/retry-held", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryHeld)},
		{Pattern: "DELETE /api/queue/groups/{group}/failed", Handler: plugin.Handle(a.clearFailedGroup)},
		{Pattern: "PUT /api/queue/groups/{group}/speed", Handler: plugin.Handle(a.setGroupSpeed)},
		{Pattern: "GET /api/services/status", Handler: plugin.Handle(a.Services)},
		{Pattern: "PUT /api/admin/queue", Handler: plugin.Handle(a.holdQueue)},
		{Pattern: "PUT /api/admin/queue/dream", Handler: plugin.Handle(a.holdDream)},
		{Pattern: "GET /api/admin/paused-models", Handler: plugin.Handle(a.pausedModels)},
		{Pattern: "DELETE /api/admin/paused-models", Handler: plugin.Handle(a.resumeModel)},
		{Pattern: "POST /api/admin/services/{service}/pause", Handler: plugin.Handle(a.pauseService)},
		{Pattern: "POST /api/admin/services/{service}/resume", Handler: plugin.Handle(a.resumeService)},
		{Pattern: "POST /api/admin/services/{service}/stop", Handler: plugin.Handle(a.stopService)},
		{Pattern: "GET /api/admin/jobs", Handler: plugin.Handle(a.openJobs)},
		{Pattern: "POST /api/admin/jobs", Handler: plugin.Handle(a.maintainJobs)},
	}
}
