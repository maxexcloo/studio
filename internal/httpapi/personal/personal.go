// Package personal is what someone sets and sees for themselves: who they are to Studio, their name, preferences,
// recent prompts and what they have made, as routes for the web app and as tools for Chat and MCP.
//
// What an administrator sets for someone else is people's, and for everyone is appsettings'. A password and
// sessions are signin's.
package personal

import (
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// API is the part of Studio's API for one's own settings.
type API struct {
	Auth   *auth.Service
	DB     *store.Store
	Events *events.Hub
	// Settings says whether the setup steps are still to come, and Studio can update itself.
	Settings    appsettings.API
	PluginNames []string
	Version     string
}

// Routes are the account and its statistics, its preferences, then its recent prompts.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/me", Handler: plugin.Handle(a.me)},
		{Pattern: "PATCH /api/me", Handler: plugin.Handle(a.updateMe)},
		{Pattern: "PUT /api/me/features", Handler: plugin.Handle(a.setPersonalFeatures)},
		{Pattern: "GET /api/stats", Handler: plugin.Handle(a.Stats)},
		{Pattern: "GET /api/settings/work", Handler: plugin.Handle(a.workDefaults)},
		{Pattern: "GET /api/preferences", Handler: plugin.Handle(a.preferences)},
		{Pattern: "PATCH /api/preferences", Handler: plugin.Handle(a.editPreferences)},
		{Pattern: "DELETE /api/preferences", Handler: plugin.Handle(a.resetPreferences)},
		{Pattern: "GET /api/prompts", Handler: plugin.Handle(a.prompts)},
		{Pattern: "POST /api/prompts", Handler: plugin.Handle(a.likePrompt)},
		{Pattern: "PATCH /api/prompts/{id}", Handler: plugin.Handle(a.pinPrompt)},
		{Pattern: "DELETE /api/prompts/{id}", Handler: plugin.Handle(a.forgetPrompt)},
		{Pattern: "DELETE /api/prompts", Handler: plugin.Handle(a.clearPrompts)},
	}
}
