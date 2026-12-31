// Package people is everyone who uses this Studio, as an administrator sees them (Administration › Users): their
// accounts, roles, groups and what each group may use, what they keep and how much, the models set for one of
// them, and erasing one with everything of theirs, as routes for the web app and as tools for Chat and MCP.
//
// What someone changes for themselves is personal's, and signing in is signin's.
package people

import (
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// API is the part of Studio's API for its people.
type API struct {
	Auth   *auth.Service
	DB     *store.Store
	Events *events.Hub
	Media  *media.Files
	Queue  *queue.Queue
}

// Routes are the accounts, what each has, then the groups.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/admin", Handler: plugin.Handle(a.admin)},
		{Pattern: "POST /api/admin/accounts", Handler: plugin.HandleStatus(http.StatusCreated, a.addAccount)},
		{Pattern: "PATCH /api/admin/accounts/{id}", Handler: plugin.Handle(a.editAccount)},
		{Pattern: "DELETE /api/admin/accounts/{id}", Handler: plugin.Handle(a.DeleteAccount)},
		{Pattern: "DELETE /api/admin/accounts/{id}/gallery", Handler: plugin.Handle(a.deleteGallery)},
		{Pattern: "GET /api/admin/accounts/{id}/work", Handler: plugin.Handle(a.AccountWork)},
		{Pattern: "PATCH /api/admin/accounts/{id}/work", Handler: plugin.Handle(a.setAccountWork)},
		{Pattern: "GET /api/gallery/owners", Handler: plugin.Handle(a.owners)},
		{Pattern: "POST /api/admin/groups", Handler: plugin.HandleStatus(http.StatusCreated, a.addGroup)},
		{Pattern: "PUT /api/admin/groups/{group}", Handler: plugin.Handle(a.saveGroup)},
		{Pattern: "DELETE /api/admin/groups/{group}", Handler: plugin.Handle(a.deleteGroup)},
		{Pattern: "PUT /api/admin/default-group", Handler: plugin.Handle(a.setDefaultGroup)},
	}
}
