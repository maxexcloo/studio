// Package signin is who is asking: the check before every route that needs an account, the session it finds,
// signing in and out, a person's sessions and their own password and username. internal/auth keeps the sessions
// and passwords, and what an account may then do is each route's to say.
//
// Which routes need no account isn't said here but in the API's own list (httpapi's open), these included.
package signin

import (
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// API is the sign-in part of Studio's API.
type API struct {
	Auth   *auth.Service
	DB     *store.Store
	Events *events.Hub
	// Background learns when people use Studio; it may be nil.
	Background *upkeep.Background
	Radiance   *radiance.Client
}

// Routes are the ways in, and a person's own sessions, password and username.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/auth/login", Handler: plugin.Public[plugin.None, plugin.None]("redirect", a.Auth.Login)},
		{Pattern: "GET /api/auth/callback", Handler: plugin.Public[signInAnswer, plugin.None]("redirect", a.Auth.Callback)},
		{Pattern: "GET /api/auth/return", Handler: plugin.Public[returnTo, plugin.None]("redirect", a.returnTo)},
		{Pattern: "GET /api/sign-in", Handler: plugin.Handle(a.signIn)},
		{Pattern: "POST /api/sign-in", Handler: plugin.Public[credentials, plugin.None]("json", a.password)},
		{Pattern: "POST /api/sign-in/set-up", Handler: plugin.Public[credentials, plugin.None]("json", a.setUp)},
		{Pattern: "PUT /api/me/password", Handler: plugin.Handle(a.changePassword)},
		{Pattern: "PUT /api/me/username", Handler: plugin.Handle(a.changeUsername)},
		{Pattern: "POST /api/auth/logout", Handler: plugin.Public[plugin.None, plugin.None]("json", a.logout)},
		{Pattern: "GET /api/sessions", Handler: plugin.Handle(a.sessions)},
		{Pattern: "DELETE /api/sessions", Handler: plugin.Handle(a.signOutOthers)},
		{Pattern: "DELETE /api/sessions/{id}", Handler: plugin.Handle(a.signOutSession)},
	}
}
