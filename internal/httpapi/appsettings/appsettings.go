// Package appsettings is Studio's own settings, the same for everyone (Administration's, beside studio.yaml and the
// environment): reading and setting each, exporting them, finding and testing a Radiance, the first setup, what
// new work starts with, and applying changes by a restart or an update, as routes for the web app and as tools
// for Chat and MCP. Which settings there are is internal/config's to say.
//
// A setting someone keeps for themselves is personal's.
package appsettings

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/updater"
)

// API is the part of Studio's API for its settings.
type API struct {
	Agent *agent.Client
	// Assistant is nil where Studio has none, as in tests.
	Assistant *choosing.Assistant
	Auth      *auth.Service
	DB        *store.Store
	Events    *events.Hub
	// Generation names the models Studio picks where a setting names none.
	Generation generation.Service
	Radiance   *radiance.Client
	// Settings is nil where Studio runs without studio.yaml, as in tests.
	Settings *Settings
	// Updater is nil unless Studio runs as a writable standalone binary.
	Updater     *updater.Updater
	PublicURL   string
	PluginNames []string
}

// Routes are how Studio is set up, what work starts with and updates, then, where there are settings to change,
// those.
func (a API) Routes() []core.Route {
	routes := []core.Route{
		{Pattern: "GET /api/settings/deployment", Handler: plugin.Handle(a.deploymentSettings)},
		{Pattern: "PUT /api/admin/work", Handler: plugin.Handle(a.saveWorkDefaults)},
		{Pattern: "POST /api/admin/radiance/test", Handler: plugin.Handle(a.testRadiance)},
		{Pattern: "GET /api/admin/update", Handler: plugin.Handle(a.UpdateStatus)},
		{Pattern: "POST /api/admin/update/check", Handler: plugin.Handle(a.CheckUpdate)},
		{Pattern: "POST /api/admin/update", Handler: plugin.HandleStatus(http.StatusAccepted, a.ApplyUpdate)},
	}
	if a.Settings != nil {
		routes = append(routes, []core.Route{
			{Pattern: "GET /api/admin/settings", Handler: plugin.Handle(a.AppSettings)},
			{Pattern: "PUT /api/admin/settings/{key}", Handler: plugin.Handle(a.SetAppSetting)},
			{Pattern: "GET /api/settings/export", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.exportSettings)},
			{Pattern: "POST /api/admin/restart", Handler: plugin.HandleStatus(http.StatusAccepted, a.Restart)},
			{Pattern: "POST /api/admin/setup", Handler: plugin.Handle(a.finishSetup)},
		}...)
	}
	return routes
}
