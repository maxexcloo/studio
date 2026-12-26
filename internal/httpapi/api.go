package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/frontend"
	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/updater"
)

type API struct {
	Auth    *auth.Service
	DB      *store.Store
	Events  *events.Hub
	Media   *media.Files
	Gallery *gallery.Service
	// Background learns when people use Studio; it may be nil.
	Background *radiance.Background
	Queue      *queue.Queue
	Radiance   *radiance.Client
	// Assistant chooses the chat models Studio writes with; it may be nil.
	Assistant *radiance.Assistant
	PublicURL string
	Plugins   map[string]plugin.Contribution
	// Agent is studio-agent, beside Radiance or in-process; nil where Studio has none.
	Agent *agent.Client
	// Settings is nil where Studio runs without studio.yaml, as in tests.
	Settings *Settings
	Version  string
	// Benchmarks is nil where Studio can't run them, as in tests.
	Benchmarks *benchmark.Runner
	// Updater is non-nil only when Studio runs as a writable standalone binary.
	Updater     *updater.Updater
	pluginNames []string
}

type handler func(http.ResponseWriter, *http.Request, auth.Session)

// Admin is the actions core tools share with their screens' routes.
func (a API) Admin() plugin.Admin {
	admin := plugin.Admin{Health: untyped(a.diagnostics), Usage: untyped(a.usage), Performance: untyped(a.performance),
		Connections: untyped(a.connections), ConnectionHealth: untyped(a.connectionsHealth), AccountWork: untyped(a.accountWork),
		Status: untyped(a.servicesStatus), Stats: untyped(a.stats), Export: func(w http.ResponseWriter, r *http.Request, account store.Account) {
			a.export(w, r, auth.Session{Account: account})
		}}
	if a.Settings != nil {
		admin.Settings, admin.SetSetting, admin.Restart = a.appSettings, a.setAppSetting, untyped(a.restart)
	}
	if a.Benchmarks != nil {
		admin.Benchmarks, admin.RunBenchmark, admin.StopBenchmark, admin.DeleteBenchmark = untyped(a.listBenchmarks), untyped(a.runBenchmark), untyped(a.stopBenchmark), untyped(a.deleteBenchmark)
	}
	if a.Updater != nil {
		admin.UpdateStatus, admin.CheckUpdate, admin.ApplyUpdate = untyped(a.updateStatus), untyped(a.checkUpdate), untyped(a.applyUpdate)
	}
	return admin
}

// untyped is an action whose answer a tool passes on as it is.
func untyped[In, Out any](call plugin.Call[In, Out]) plugin.Call[In, any] {
	return func(ctx context.Context, account store.Account, in In) (any, error) { return call(ctx, account, in) }
}

// Route is one of Studio's routes and the wire types it serves.
type Route struct {
	Pattern string
	// Methods are those a Pattern without one serves.
	Methods []string
	Handler plugin.Handler
	// open is a route that signs its caller in itself, or needs no account.
	open bool
}

// Routes are Studio's own routes, then each plugin's.
func (a API) Routes() []Route {
	routes := []Route{
		{Pattern: "GET /api/ping", Handler: plugin.Handle(ping), open: true},
		{Pattern: "GET /api/auth/login", Handler: todoOpen(a.Auth.Login), open: true},
		{Pattern: "GET /api/auth/callback", Handler: todoOpen(a.Auth.Callback), open: true},
		{Pattern: "GET /api/sign-in", Handler: todoOpen(a.signIn), open: true},
		{Pattern: "POST /api/sign-in", Handler: todoOpen(a.password), open: true},
		{Pattern: "POST /api/sign-in/set-up", Handler: todoOpen(a.setUp), open: true},
		{Pattern: "PUT /api/me/password", Handler: todo(a.changePassword)},
		{Pattern: "PUT /api/me/username", Handler: todo(a.changeUsername)},
		{Pattern: "POST /api/auth/logout", Handler: todoOpen(a.logout), open: true},
		{Pattern: "GET /api/me", Handler: todo(a.me)},
		{Pattern: "PATCH /api/me", Handler: todo(a.updateMe)},
		{Pattern: "GET /api/models", Handler: todo(a.models)},
		{Pattern: "GET /api/models/times", Handler: todo(a.modelTimes)},
		{Pattern: "POST /api/jobs", Handler: todo(a.createJob)},
		{Pattern: "POST /api/jobs/check", Handler: todo(a.checkJob)},
		{Pattern: "GET /api/jobs", Handler: todo(a.listJobs)},
		{Pattern: "GET /api/jobs/{id}", Handler: todo(a.job)},
		{Pattern: "GET /api/jobs/{id}/settings", Handler: todo(a.jobSettings)},
		{Pattern: "GET /api/jobs/{id}/previews/{index}", Handler: todo(a.preview)},
		{Pattern: "DELETE /api/jobs/{id}", Handler: todo(a.cancelJob)},
		{Pattern: "GET /api/upscale", Handler: todo(a.upscaleOptions)},
		{Pattern: "GET /api/audio/voices", Handler: todo(a.voices)},
		{Pattern: "GET /api/media", Handler: todo(a.listMedia)},
		{Pattern: "GET /api/media/{id}", Handler: todo(a.getMedia)},
		{Pattern: "DELETE /api/media/{id}", Handler: todo(a.deleteMedia)},
		{Pattern: "GET /api/media/{id}/file", Handler: todo(a.file)},
		{Pattern: "GET /api/media/{id}/thumb", Handler: todo(a.thumb)},
		{Pattern: "GET /api/media/{id}/waveform", Handler: todo(a.waveform)},
		{Pattern: "POST /api/media/{id}/mask", Handler: todo(a.mask)},
		{Pattern: "PATCH /api/media/{id}", Handler: todo(a.editMedia)},
		{Pattern: "PUT /api/media/{id}/verdict", Handler: todo(a.verdict)},
		{Pattern: "PUT /api/media/{id}/upscale", Handler: todo(a.showUpscale)},
		{Pattern: "DELETE /api/media/{id}/verdict", Handler: todo(a.verdict)},
		{Pattern: "POST /api/media/{id}/report", Handler: todo(a.report)},
		{Pattern: "GET /api/media/{id}/derived", Handler: todo(a.derived)},
		{Pattern: "GET /api/media/{id}/versions", Handler: todo(a.versions)},
		{Pattern: "GET /api/media/{id}/upscales", Handler: todo(a.upscales)},
		{Pattern: "GET /api/sets", Handler: todo(a.listSets)},
		{Pattern: "PUT /api/sets/{set}", Handler: todo(a.updateSet)},
		{Pattern: "GET /api/characters", Handler: todo(a.characters)},
		{Pattern: "GET /api/characters/cards", Handler: todo(a.characterCards)},
		{Pattern: "POST /api/characters", Handler: todo(a.characters)},
		{Pattern: "PUT /api/characters/{id}", Handler: todo(a.characters)},
		{Pattern: "DELETE /api/characters/{id}", Handler: todo(a.characters)},
		{Pattern: "GET /api/gallery/views", Handler: todo(a.views)},
		{Pattern: "POST /api/gallery/views", Handler: todo(a.views)},
		{Pattern: "PUT /api/gallery/views/{view}", Handler: todo(a.views)},
		{Pattern: "DELETE /api/gallery/views/{view}", Handler: todo(a.views)},
		{Pattern: "GET /api/admin", Handler: todo(a.admin)},
		{Pattern: "POST /api/admin/accounts", Handler: todo(a.adminAccount)},
		{Pattern: "PATCH /api/admin/accounts/{id}", Handler: todo(a.adminAccount)},
		{Pattern: "DELETE /api/admin/accounts/{id}", Handler: todo(a.adminAccount)},
		{Pattern: "POST /api/admin/groups", Handler: todo(a.adminGroup)},
		{Pattern: "PUT /api/admin/groups/{group}", Handler: todo(a.adminGroup)},
		{Pattern: "DELETE /api/admin/groups/{group}", Handler: todo(a.adminGroup)},
		{Pattern: "PUT /api/admin/default-group", Handler: todo(a.adminDefault)},
		{Pattern: "GET /api/admin/update", Handler: plugin.Handle(a.updateStatus)},
		{Pattern: "POST /api/admin/update/check", Handler: plugin.Handle(a.checkUpdate)},
		{Pattern: "POST /api/admin/update", Handler: plugin.HandleStatus(http.StatusAccepted, a.applyUpdate)},
		{Pattern: "PUT /api/me/features", Handler: todo(a.personalFeatures)},
		{Pattern: "GET /api/events", Handler: todo(a.stream)},
		{Pattern: "GET /api/ready", Handler: todoOpen(a.ready), open: true},
		{Pattern: "GET /api/diagnostics", Handler: plugin.Handle(a.diagnostics)},
		{Pattern: "GET /api/services/status", Handler: plugin.Handle(a.servicesStatus)},
		{Pattern: "GET /api/usage-statistics", Handler: plugin.Handle(a.usage)},
		{Pattern: "GET /api/stats", Handler: plugin.Handle(a.stats)},
		{Pattern: "POST /api/estimate", Handler: todo(a.estimate)},
		{Pattern: "GET /api/queue", Handler: todo(a.queueState)},
		{Pattern: "PUT /api/queue", Handler: todo(a.pauseQueue)},
		{Pattern: "DELETE /api/queue/failed", Handler: todo(a.clearFailed)},
		{Pattern: "POST /api/queue/retry-failed", Handler: todo(a.retryFailed)},
		{Pattern: "POST /api/queue/cancel", Handler: todo(a.stopAll)},
		{Pattern: "POST /api/queue/groups/{group}/pause", Handler: todo(a.pauseGroup)},
		{Pattern: "POST /api/queue/groups/{group}/resume", Handler: todo(a.resumeGroup)},
		{Pattern: "POST /api/queue/groups/{group}/cancel", Handler: todo(a.cancelGroup)},
		{Pattern: "POST /api/queue/groups/{group}/cancel-waiting", Handler: todo(a.cancelWaitingGroup)},
		{Pattern: "POST /api/queue/groups/{group}/retry-failed", Handler: todo(a.retryFailedGroup)},
		{Pattern: "DELETE /api/queue/groups/{group}/failed", Handler: todo(a.clearFailedGroup)},
		{Pattern: "PUT /api/queue/groups/{group}/speed", Handler: todo(a.setGroupSpeed)},
		{Pattern: "PUT /api/admin/queue", Handler: todo(a.holdQueue)},
		{Pattern: "GET /api/admin/paused-models", Handler: todo(a.pausedModels)},
		{Pattern: "DELETE /api/admin/paused-models", Handler: todo(a.pausedModels)},
		{Pattern: "POST /api/admin/services/{service}/pause", Handler: todo(a.pauseService)},
		{Pattern: "POST /api/admin/services/{service}/resume", Handler: todo(a.resumeService)},
		{Pattern: "POST /api/admin/services/{service}/stop", Handler: todo(a.stopService)},
		{Pattern: "GET /api/admin/cards", Handler: todo(a.cards)},
		{Pattern: "GET /api/admin/performance", Handler: plugin.Handle(a.performance)},
		{Pattern: "GET /api/admin/benchmarks", Handler: plugin.Handle(a.listBenchmarks)},
		{Pattern: "GET /api/admin/benchmarks/{id}", Handler: todo(a.benchmarkDetails)},
		{Pattern: "POST /api/admin/benchmarks", Handler: todo(a.addBenchmark)},
		{Pattern: "DELETE /api/admin/benchmarks/{id}", Handler: plugin.Handle(a.deleteBenchmark)},
		{Pattern: "POST /api/admin/benchmarks/run", Handler: plugin.HandleStatus(http.StatusAccepted, a.runBenchmark)},
		{Pattern: "DELETE /api/admin/benchmarks/run", Handler: plugin.Handle(a.stopBenchmark)},
		{Pattern: "GET /api/admin/jobs", Handler: todo(a.adminJobs)},
		{Pattern: "POST /api/admin/jobs", Handler: todo(a.adminJobs)},
		{Pattern: "POST /api/jobs/{id}/retry", Handler: todo(a.retryJob)},
		{Pattern: "POST /api/jobs/{id}/local", Handler: todo(a.runLocally)},
		{Pattern: "POST /api/jobs/{id}/smaller", Handler: todo(a.retrySmaller)},
		{Pattern: "PATCH /api/queue/position", Handler: todo(a.moveJobs)},
		{Pattern: "POST /share", Handler: todoOpen(a.shareTarget), open: true},
		{Pattern: "GET /api/gallery/export", Handler: todo(a.export)},
		{Pattern: "POST /api/media/import", Handler: todo(a.uploadMedia)},
		{Pattern: "POST /api/media/import/url", Handler: todo(a.importURL)},
		{Pattern: "GET /api/media/{id}/frame", Handler: todo(a.frame)},
		{Pattern: "GET /api/media/{id}/gif", Handler: todo(a.gif)},
		{Pattern: "POST /api/media/{id}/frames", Handler: todo(a.keepFrame)},
		{Pattern: "POST /api/media/{id}/video-edit", Handler: todo(a.videoEdit)},
		{Pattern: "GET /api/reference-assets", Handler: todo(a.listReferences)},
		{Pattern: "POST /api/reference-assets/from-gallery", Handler: todo(a.referenceRoutes)},
		{Pattern: "POST /api/reference-assets/upload", Handler: todo(a.uploadReference)},
		{Pattern: "GET /api/reference-assets/{id}/file", Handler: todo(a.referenceFile)},
		{Pattern: "GET /api/gallery/owners", Handler: todo(a.owners)},
		{Pattern: "GET /api/admin/accounts/{id}/work", Handler: plugin.Handle(a.accountWork)},
		{Pattern: "PATCH /api/admin/accounts/{id}/work", Handler: plugin.Handle(a.setAccountWork)},
		{Pattern: "DELETE /api/admin/accounts/{id}/gallery", Handler: todo(a.deleteGallery)},
		{Pattern: "GET /api/gallery/timeline", Handler: todo(a.timeline)},
		{Pattern: "GET /api/gallery/counts", Handler: todo(a.pageCounts)},
		{Pattern: "GET /api/gallery/filters", Handler: todo(a.facets)},
		{Pattern: "GET /api/gallery/tags", Handler: todo(a.tags)},
		{Pattern: "GET /api/admin/gallery/descriptions", Handler: todo(a.descriptions)},
		{Pattern: "GET /api/admin/assistant", Handler: todo(a.assistantStatus)},
		{Pattern: "GET /api/admin/connections", Handler: plugin.Handle(a.connections)},
		{Pattern: "GET /api/admin/connections/health", Handler: plugin.Handle(a.connectionsHealth)},
		{Pattern: "POST /api/admin/radiance/test", Handler: todo(a.testRadiance)},
		{Pattern: "GET /api/admin/radiance/history", Handler: todo(a.radianceHistory)},
		{Pattern: "POST /api/admin/gallery/descriptions", Handler: todo(a.descriptions)},
		{Pattern: "GET /api/gallery/collections", Handler: todo(a.collections)},
		{Pattern: "POST /api/gallery/collections", Handler: todo(a.collections)},
		{Pattern: "PUT /api/gallery/collections/{collection}", Handler: todo(a.collections)},
		{Pattern: "DELETE /api/gallery/collections/{collection}", Handler: todo(a.collections)},
		{Pattern: "POST /api/gallery/collections/{collection}/media", Handler: todo(a.collectionMedia)},
		{Pattern: "DELETE /api/gallery/collections/{collection}/media", Handler: todo(a.collectionMedia)},
		{Pattern: "PATCH /api/media/{id}/marks", Handler: todo(a.markMedia)},
		{Pattern: "POST /api/media/bulk", Handler: todo(a.bulkMedia)},
		{Pattern: "GET /api/preferences", Handler: todo(a.preferences)},
		{Pattern: "PATCH /api/preferences", Handler: todo(a.preferences)},
		{Pattern: "DELETE /api/preferences", Handler: todo(a.preferences)},
		{Pattern: "GET /api/sessions", Handler: todo(a.sessions)},
		{Pattern: "DELETE /api/sessions", Handler: todo(a.signOutOthers)},
		{Pattern: "DELETE /api/sessions/{id}", Handler: todo(a.sessions)},
		{Pattern: "GET /api/prompts", Handler: todo(a.prompts)},
		{Pattern: "POST /api/prompts", Handler: todo(a.prompts)},
		{Pattern: "PATCH /api/prompts/{id}", Handler: todo(a.prompts)},
		{Pattern: "DELETE /api/prompts/{id}", Handler: todo(a.prompts)},
		{Pattern: "DELETE /api/prompts", Handler: todo(a.prompts)},
		{Pattern: "GET /api/settings/deployment", Handler: todo(a.deploymentSettings)},
		{Pattern: "GET /api/settings/work", Handler: todo(a.workDefaults)},
		{Pattern: "PUT /api/admin/work", Handler: todo(a.workDefaults)},
	}
	if a.Settings != nil {
		routes = append(routes, []Route{
			{Pattern: "GET /api/admin/settings", Handler: plugin.Handle(a.appSettings)},
			{Pattern: "PUT /api/admin/settings/{key}", Handler: plugin.Handle(a.setAppSetting)},
			{Pattern: "GET /api/settings/export", Handler: todo(a.exportSettings)},
			{Pattern: "POST /api/admin/restart", Handler: plugin.HandleStatus(http.StatusAccepted, a.restart)},
			{Pattern: "POST /api/admin/setup", Handler: todo(a.finishSetup)},
		}...)
	}
	for id, part := range a.Plugins {
		for _, mount := range part.Mounts {
			routes = append(routes, Route{Pattern: mount.Pattern, Methods: mount.Methods, Handler: mount.Handler, open: true})
		}
		prefix := "/api/plugins/" + id
		if part.Core {
			prefix = "/api/" + id
		}
		for _, route := range part.Routes {
			routes = append(routes, Route{Pattern: route.Method + " " + prefix + route.Path, Handler: route.Handler})
		}
	}
	return routes
}

// todo and todoOpen are handlers whose types are not declared yet.
func todo(next handler) plugin.Handler {
	return plugin.Todo(func(w http.ResponseWriter, r *http.Request, _ store.Account) { next(w, r, sessionOf(r.Context())) })
}

func todoOpen(next http.HandlerFunc) plugin.Handler { return plugin.TodoPublic(next) }

func (a API) Handler() http.Handler {
	for id, part := range a.Plugins {
		if !part.Core {
			a.pluginNames = append(a.pluginNames, id)
		}
	}
	slices.Sort(a.pluginNames)
	mux := http.NewServeMux()
	for _, route := range a.Routes() {
		serve := func(w http.ResponseWriter, r *http.Request) {
			route.Handler.Serve(w, r, sessionOf(r.Context()).Account)
		}
		if !route.open {
			serve = a.authenticated(serve)
		}
		mux.HandleFunc(route.Pattern, serve)
	}
	mux.HandleFunc(radianceProxyPrefix, a.authenticated(a.radianceRedirect))
	mux.HandleFunc(radianceProxyPrefix+"/", a.authenticated(a.radianceProxy(a.Radiance.Proxy(radianceProxyPrefix))))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		plugin.Problem(w, http.StatusNotFound, "API route not found")
	})
	mux.HandleFunc("/", webHandler(frontend.Files))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == radianceProxyPrefix || strings.HasPrefix(r.URL.Path, radianceProxyPrefix+"/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		// Single-user Studio answers only this computer; health checks still reach it.
		if a.Auth != nil && a.Auth.SingleUser() && r.URL.Path != "/api/ping" && r.URL.Path != "/api/ready" && !auth.ThisComputer(r, a.PublicURL) {
			plugin.Problem(w, http.StatusForbidden, "Single-user Studio opens only on the computer it runs on")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !a.sameOrigin(r) {
			plugin.Problem(w, http.StatusForbidden, "Request must come from Studio's origin")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (a API) sameOrigin(r *http.Request) bool {
	if origin := r.Header.Get("Origin"); origin != "" {
		pub := strings.TrimRight(a.PublicURL, "/")
		if origin == pub {
			return true
		}
		o, err := url.Parse(origin)
		if err != nil || (o.Scheme != "http" && o.Scheme != "https") || o.Host == "" {
			return false
		}
		if p, err := url.Parse(pub); err == nil && isLoopbackHost(p.Hostname()) && isLoopbackHost(o.Hostname()) &&
			o.Scheme == p.Scheme && effectivePort(o) == effectivePort(p) {
			return true
		}
		unset := a.PublicURL == ""
		if !unset && a.Settings != nil {
			unset = a.Settings.Running["server.public-url"].Source == "" && !a.Settings.File.Has("server.public-url") && !config.HasEnv("server.public-url")
		}
		return unset && r.Host != "" && strings.EqualFold(o.Host, r.Host)
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "cross-site", "same-site":
		return false
	default:
		return true
	}
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func effectivePort(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	if u.Scheme == "https" {
		return "443"
	}
	return "80"
}

type pong struct {
	Status string `json:"status"`
}

func ping(context.Context, store.Account, plugin.None) (pong, error) { return pong{"ok"}, nil }

type sessionKey struct{}

// sessionOf is the session a signed-in request came with, for a call that needs more than its account.
func sessionOf(ctx context.Context) auth.Session {
	session, _ := ctx.Value(sessionKey{}).(auth.Session)
	return session
}

func (a API) authenticated(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		session, err := a.Auth.Authenticate(w, r)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			plugin.Problem(w, http.StatusUnauthorized, "Sign in to Studio")
		case err != nil:
			plugin.Internal(w, err)
		default:
			a.Background.Touch()
			account := session.Account.ID
			next(w, r.WithContext(radiance.WithLoading(context.WithValue(r.Context(), sessionKey{}, session), func(model string) {
				store.ModelLoads.Publish(a.Events.Publish, account, store.ModelLoading{Model: model})
			})))
		}
	}
}

func (a API) logout(w http.ResponseWriter, r *http.Request) {
	key := a.Auth.SessionKey(r)
	if err := a.Auth.Logout(w, r); err != nil {
		plugin.Internal(w, err)
		return
	}
	a.Events.Disconnect(key)
	w.WriteHeader(http.StatusNoContent)
}

// lookup answers a failed request as every feature does, naming a missing record as an item.
func lookup(w http.ResponseWriter, err error) bool { return plugin.Respond(w, err, "Item not found") }

func positive(value string) (int64, error) {
	n, err := strconv.ParseInt(value, 10, 64)
	if err == nil && n < 1 {
		err = errors.New("expected positive integer")
	}
	return n, err
}

func pagination(w http.ResponseWriter, r *http.Request) (before int64, limit int, ok bool) {
	before, limit = math.MaxInt64, 50
	var err error
	if raw := r.URL.Query().Get("cursor"); raw != "" {
		before, err = positive(raw)
		if err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid cursor")
			return 0, 0, false
		}
	}
	limit, ok = pageLimit(w, r)
	return before, limit, ok
}

func pageLimit(w http.ResponseWriter, r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return 50, true
	}
	n, err := positive(raw)
	if err != nil || n > 100 {
		plugin.Problem(w, http.StatusBadRequest, "Limit must be between 1 and 100")
		return 0, false
	}
	return int(n), true
}

type listPage[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor,omitempty"`
}

func page[T any](w http.ResponseWriter, items []T, limit int, key func(T) int64) {
	result := listPage[T]{Items: items}
	if len(items) > limit {
		result.Items = items[:limit]
		result.NextCursor = strconv.FormatInt(key(items[limit-1]), 10)
	}
	plugin.JSON(w, http.StatusOK, result)
}

func (a API) me(w http.ResponseWriter, r *http.Request, session auth.Session) {
	password, err := a.Auth.HasPassword(r.Context(), session.Account.ID)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	setup, err := a.needsSetup(r, session.Account)
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, struct {
		store.Account
		EnabledPlugins []string `json:"enabledPlugins"`
		// Password says the account signs in with a password, which it can change.
		Password bool `json:"password"`
		// Setup opens the setup steps, for the first administrator of a new Studio.
		Setup   bool   `json:"setup"`
		Updates bool   `json:"updates,omitempty"`
		Version string `json:"version"`
	}{session.Account, a.pluginNames, password, setup, session.Account.Role == store.Administrator && a.Updater != nil, a.Version})
}

func (a API) updateMe(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var body struct {
		Name string `json:"name"`
	}
	if !plugin.Decode(w, r, &body) {
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len(name) > store.MaxAccountName {
		plugin.Problem(w, http.StatusBadRequest, "Provide a display name of up to 128 characters")
		return
	}
	account, err := a.DB.RenameAccount(r.Context(), session.Account.ID, name)
	if !lookup(w, err) {
		return
	}
	a.notifyAccess(r, "account.changed", account.ID, "")
	plugin.JSON(w, http.StatusOK, account)
}
