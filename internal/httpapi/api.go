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
	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/statistics"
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

// Admin is the actions core tools share with their screens' routes.
func (a API) Admin() plugin.Admin {
	admin := plugin.Admin{Health: untyped(a.diagnostics), Usage: untyped(a.usage), Performance: untyped(a.performance),
		Connections: untyped(a.connections), ConnectionHealth: untyped(a.allConnectionsHealth), AccountWork: untyped(a.accountWork), DeleteAccount: untyped(a.deleteAccount),
		Status: untyped(a.servicesStatus), Stats: untyped(a.stats), Export: a.export}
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
	return func(ctx context.Context, account accounts.Account, in In) (any, error) { return call(ctx, account, in) }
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
		{Pattern: "GET /api/auth/login", Handler: plugin.Public[plugin.None, plugin.None]("redirect", a.Auth.Login), open: true},
		{Pattern: "GET /api/auth/callback", Handler: plugin.Public[signInAnswer, plugin.None]("redirect", a.Auth.Callback), open: true},
		{Pattern: "GET /api/auth/return", Handler: plugin.Public[returnTo, plugin.None]("redirect", a.returnTo), open: true},
		{Pattern: "GET /api/sign-in", Handler: plugin.Handle(a.signIn), open: true},
		{Pattern: "POST /api/sign-in", Handler: plugin.Public[credentials, plugin.None]("json", a.password), open: true},
		{Pattern: "POST /api/sign-in/set-up", Handler: plugin.Public[credentials, plugin.None]("json", a.setUp), open: true},
		{Pattern: "PUT /api/me/password", Handler: plugin.Handle(a.changePassword)},
		{Pattern: "PUT /api/me/username", Handler: plugin.Handle(a.changeUsername)},
		{Pattern: "POST /api/auth/logout", Handler: plugin.Public[plugin.None, plugin.None]("json", a.logout), open: true},
		{Pattern: "GET /api/me", Handler: plugin.Handle(a.me)},
		{Pattern: "PATCH /api/me", Handler: plugin.Handle(a.updateMe)},
		{Pattern: "GET /api/models", Handler: plugin.Handle(a.models)},
		{Pattern: "GET /api/models/times", Handler: plugin.Handle(a.modelTimes)},
		{Pattern: "POST /api/jobs", Handler: plugin.Raw[jobForm, jobs.Job]("json", a.createJob)},
		{Pattern: "POST /api/jobs/check", Handler: withJob(a.checkJob)},
		{Pattern: "GET /api/jobs", Handler: plugin.Handle(a.listJobs)},
		{Pattern: "GET /api/jobs/{id}", Handler: plugin.Handle(a.job)},
		{Pattern: "GET /api/jobs/{id}/history", Handler: plugin.Handle(a.jobHistory)},
		{Pattern: "GET /api/jobs/{id}/settings", Handler: plugin.Handle(a.jobSettings)},
		{Pattern: "GET /api/jobs/{id}/previews/{index}", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.preview)},
		{Pattern: "DELETE /api/jobs/{id}", Handler: plugin.HandleStatus(http.StatusAccepted, a.cancelJob)},
		{Pattern: "GET /api/upscale", Handler: plugin.Handle(a.upscaleOptions)},
		{Pattern: "GET /api/audio/voices", Handler: plugin.Handle(a.voices)},
		{Pattern: "GET /api/media", Handler: plugin.Handle(a.listMedia)},
		{Pattern: "GET /api/media/{id}", Handler: plugin.Handle(a.getMedia)},
		{Pattern: "DELETE /api/media/{id}", Handler: plugin.Handle(a.deleteMedia)},
		{Pattern: "GET /api/media/{id}/file", Handler: plugin.Raw[fileQuery, plugin.File]("binary", a.file)},
		{Pattern: "GET /api/media/{id}/thumb", Handler: plugin.Raw[ranged, plugin.File]("binary", a.thumb)},
		{Pattern: "GET /api/media/{id}/waveform", Handler: plugin.Raw[plugin.None, media.Waveform]("json", a.waveform)},
		{Pattern: "POST /api/media/{id}/mask", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.mask)},
		{Pattern: "PATCH /api/media/{id}", Handler: plugin.Handle(a.editMedia)},
		{Pattern: "PUT /api/media/{id}/verdict", Handler: plugin.Handle(a.rate)},
		{Pattern: "PUT /api/media/{id}/upscale", Handler: plugin.Handle(a.showUpscale)},
		{Pattern: "DELETE /api/media/{id}/verdict", Handler: plugin.Handle(a.undoVerdict)},
		{Pattern: "POST /api/media/{id}/report", Handler: plugin.Handle(a.report)},
		{Pattern: "GET /api/media/{id}/derived", Handler: plugin.Handle(a.derived)},
		{Pattern: "GET /api/media/{id}/versions", Handler: plugin.Handle(a.versions)},
		{Pattern: "GET /api/media/{id}/upscales", Handler: plugin.Handle(a.upscales)},
		{Pattern: "GET /api/sets", Handler: plugin.Handle(a.listSets)},
		{Pattern: "PUT /api/sets/{set}", Handler: plugin.Handle(a.updateSet)},
		{Pattern: "GET /api/characters", Handler: plugin.Handle(a.characters)},
		{Pattern: "POST /api/characters", Handler: plugin.Handle(a.createCharacter)},
		{Pattern: "POST /api/characters/pictures", Handler: plugin.HandleStatus(http.StatusAccepted, a.createCharacterPicture)},
		{Pattern: "PUT /api/characters/{id}", Handler: plugin.Handle(a.saveCharacter)},
		{Pattern: "DELETE /api/characters/{id}", Handler: plugin.Handle(a.deleteCharacter)},
		{Pattern: "GET /api/gallery/views", Handler: plugin.Handle(a.views)},
		{Pattern: "POST /api/gallery/views", Handler: plugin.HandleStatus(http.StatusCreated, a.saveView)},
		{Pattern: "PUT /api/gallery/views/{view}", Handler: plugin.Handle(a.saveView)},
		{Pattern: "DELETE /api/gallery/views/{view}", Handler: plugin.Handle(a.deleteView)},
		{Pattern: "GET /api/admin", Handler: plugin.Handle(a.admin)},
		{Pattern: "POST /api/admin/accounts", Handler: plugin.HandleStatus(http.StatusCreated, a.addAccount)},
		{Pattern: "PATCH /api/admin/accounts/{id}", Handler: plugin.Handle(a.editAccount)},
		{Pattern: "DELETE /api/admin/accounts/{id}", Handler: plugin.Handle(a.deleteAccount)},
		{Pattern: "POST /api/admin/groups", Handler: plugin.HandleStatus(http.StatusCreated, a.addGroup)},
		{Pattern: "PUT /api/admin/groups/{group}", Handler: plugin.Handle(a.saveGroup)},
		{Pattern: "DELETE /api/admin/groups/{group}", Handler: plugin.Handle(a.deleteGroup)},
		{Pattern: "PUT /api/admin/default-group", Handler: plugin.Handle(a.setDefaultGroup)},
		{Pattern: "GET /api/admin/update", Handler: plugin.Handle(a.updateStatus)},
		{Pattern: "POST /api/admin/update/check", Handler: plugin.Handle(a.checkUpdate)},
		{Pattern: "POST /api/admin/update", Handler: plugin.HandleStatus(http.StatusAccepted, a.applyUpdate)},
		{Pattern: "PUT /api/me/features", Handler: plugin.Handle(a.setPersonalFeatures)},
		{Pattern: "GET /api/events", Handler: plugin.Raw[streamStart, plugin.EventStream]("event-stream", a.stream)},
		{Pattern: "GET /api/ready", Handler: plugin.Handle(a.ready), open: true},
		{Pattern: "GET /api/diagnostics", Handler: plugin.Handle(a.diagnostics)},
		{Pattern: "GET /api/services/status", Handler: plugin.Handle(a.servicesStatus)},
		{Pattern: "GET /api/usage-statistics", Handler: plugin.Handle(a.usage)},
		{Pattern: "GET /api/stats", Handler: plugin.Handle(a.stats)},
		{Pattern: "POST /api/estimate", Handler: withJob(a.estimate)},
		{Pattern: "GET /api/queue", Handler: plugin.Handle(a.queueState)},
		{Pattern: "PUT /api/queue", Handler: plugin.Handle(a.pauseQueue)},
		{Pattern: "DELETE /api/queue/failed", Handler: plugin.Handle(a.clearFailed)},
		{Pattern: "POST /api/queue/retry-failed", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryFailed)},
		{Pattern: "POST /api/queue/cancel", Handler: plugin.Handle(a.stopAll)},
		{Pattern: "POST /api/queue/groups/{group}/pause", Handler: plugin.Handle(a.pauseGroup)},
		{Pattern: "POST /api/queue/groups/{group}/resume", Handler: plugin.Handle(a.resumeGroup)},
		{Pattern: "POST /api/queue/groups/{group}/cancel", Handler: plugin.Handle(a.cancelGroup)},
		{Pattern: "POST /api/queue/groups/{group}/cancel-waiting", Handler: plugin.Handle(a.cancelWaitingGroup)},
		{Pattern: "POST /api/queue/groups/{group}/retry-failed", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryFailedGroup)},
		{Pattern: "POST /api/queue/groups/{group}/retry-held", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryHeld)},
		{Pattern: "DELETE /api/queue/groups/{group}/failed", Handler: plugin.Handle(a.clearFailedGroup)},
		{Pattern: "PUT /api/queue/groups/{group}/speed", Handler: plugin.Handle(a.setGroupSpeed)},
		{Pattern: "PUT /api/admin/queue", Handler: plugin.Handle(a.holdQueue)},
		{Pattern: "PUT /api/admin/queue/dream", Handler: plugin.Handle(a.holdDream)},
		{Pattern: "GET /api/admin/paused-models", Handler: plugin.Handle(a.pausedModels)},
		{Pattern: "DELETE /api/admin/paused-models", Handler: plugin.Handle(a.resumeModel)},
		{Pattern: "POST /api/admin/services/{service}/pause", Handler: plugin.Handle(a.pauseService)},
		{Pattern: "POST /api/admin/services/{service}/resume", Handler: plugin.Handle(a.resumeService)},
		{Pattern: "POST /api/admin/services/{service}/stop", Handler: plugin.Handle(a.stopService)},
		{Pattern: "GET /api/admin/cards", Handler: plugin.Handle(a.cards)},
		{Pattern: "GET /api/admin/performance", Handler: plugin.Handle(a.performance)},
		{Pattern: "GET /api/admin/benchmarks", Handler: plugin.Handle(a.listBenchmarks)},
		{Pattern: "GET /api/admin/benchmarks/{id}", Handler: plugin.Handle(a.benchmarkDetails)},
		{Pattern: "POST /api/admin/benchmarks", Handler: plugin.Raw[benchmarkFile, []statistics.Benchmark]("json", a.addBenchmark)},
		{Pattern: "DELETE /api/admin/benchmarks/{id}", Handler: plugin.Handle(a.deleteBenchmark)},
		{Pattern: "POST /api/admin/benchmarks/run", Handler: plugin.HandleStatus(http.StatusAccepted, a.runBenchmark)},
		{Pattern: "DELETE /api/admin/benchmarks/run", Handler: plugin.Handle(a.stopBenchmark)},
		{Pattern: "GET /api/admin/jobs", Handler: plugin.Handle(a.openJobs)},
		{Pattern: "POST /api/admin/jobs", Handler: plugin.Handle(a.maintainJobs)},
		{Pattern: "POST /api/jobs/{id}/retry", Handler: plugin.HandleStatus(http.StatusAccepted, a.retryJob)},
		{Pattern: "POST /api/jobs/{id}/local", Handler: plugin.HandleStatus(http.StatusAccepted, a.runLocally)},
		{Pattern: "POST /api/jobs/{id}/smaller", Handler: plugin.HandleStatus(http.StatusAccepted, a.retrySmaller)},
		{Pattern: "PATCH /api/queue/position", Handler: plugin.Handle(a.moveJobs)},
		{Pattern: "POST /share", Handler: plugin.Public[plugin.Form, plugin.None]("redirect", a.shareTarget), open: true},
		{Pattern: "GET /api/gallery/export", Handler: plugin.Raw[exportQuery, plugin.File]("binary", a.export)},
		{Pattern: "POST /api/media/import", Handler: plugin.Raw[plugin.Form, []uploadResult]("json", a.uploadMedia)},
		{Pattern: "POST /api/media/import/url", Handler: plugin.HandleStatus(http.StatusCreated, a.importURL)},
		{Pattern: "POST /api/media/join", Handler: plugin.HandleStatus(http.StatusCreated, a.joinClips)},
		{Pattern: "GET /api/media/{id}/frame", Handler: plugin.Raw[frameQuery, plugin.File]("binary", a.frame)},
		{Pattern: "GET /api/media/{id}/gif", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.gif)},
		{Pattern: "POST /api/media/{id}/frames", Handler: plugin.HandleStatus(http.StatusCreated, a.keepFrame)},
		{Pattern: "POST /api/media/{id}/video-edit", Handler: plugin.HandleStatus(http.StatusCreated, a.videoEdit)},
		{Pattern: "POST /api/reference-assets/from-gallery", Handler: plugin.HandleStatus(http.StatusCreated, a.saveReference)},
		{Pattern: "POST /api/reference-assets/upload", Handler: plugin.Raw[plugin.Form, []uploadResult]("json", a.uploadReference)},
		{Pattern: "GET /api/gallery/owners", Handler: plugin.Handle(a.owners)},
		{Pattern: "GET /api/admin/accounts/{id}/work", Handler: plugin.Handle(a.accountWork)},
		{Pattern: "PATCH /api/admin/accounts/{id}/work", Handler: plugin.Handle(a.setAccountWork)},
		{Pattern: "DELETE /api/admin/accounts/{id}/gallery", Handler: plugin.Handle(a.deleteGallery)},
		{Pattern: "GET /api/gallery/timeline", Handler: plugin.Handle(a.timeline)},
		{Pattern: "GET /api/gallery/counts", Handler: plugin.Handle(a.pageCounts)},
		{Pattern: "GET /api/gallery/filters", Handler: plugin.Handle(a.facets)},
		{Pattern: "GET /api/gallery/tags", Handler: plugin.Handle(a.tags)},
		{Pattern: "GET /api/admin/gallery/descriptions", Handler: plugin.Handle(a.descriptions)},
		{Pattern: "GET /api/admin/assistant", Handler: plugin.Handle(a.assistantStatus)},
		{Pattern: "GET /api/admin/connections", Handler: plugin.Handle(a.connections)},
		{Pattern: "GET /api/admin/connections/health", Handler: plugin.Handle(a.connectionsHealth)},
		{Pattern: "POST /api/admin/radiance/test", Handler: plugin.Handle(a.testRadiance)},
		{Pattern: "GET /api/admin/radiance/history", Handler: plugin.Handle(a.radianceHistory)},
		{Pattern: "POST /api/admin/gallery/descriptions", Handler: plugin.Handle(a.describe)},
		{Pattern: "GET /api/gallery/collections", Handler: plugin.Handle(a.collections)},
		{Pattern: "GET /api/gallery/collections/holding", Handler: plugin.Handle(a.collectionsHolding)},
		{Pattern: "POST /api/gallery/collections", Handler: plugin.Handle(a.saveCollection)},
		{Pattern: "PUT /api/gallery/collections/{collection}", Handler: plugin.Handle(a.saveCollection)},
		{Pattern: "DELETE /api/gallery/collections/{collection}", Handler: plugin.Handle(a.deleteCollection)},
		{Pattern: "POST /api/gallery/collections/{collection}/media", Handler: plugin.Handle(a.collect)},
		{Pattern: "DELETE /api/gallery/collections/{collection}/media", Handler: plugin.Handle(a.uncollect)},
		{Pattern: "PATCH /api/media/{id}/marks", Handler: plugin.Handle(a.markMedia)},
		{Pattern: "POST /api/media/bulk", Handler: plugin.Handle(a.bulkMedia)},
		{Pattern: "GET /api/preferences", Handler: plugin.Handle(a.preferences)},
		{Pattern: "PATCH /api/preferences", Handler: plugin.Handle(a.editPreferences)},
		{Pattern: "DELETE /api/preferences", Handler: plugin.Handle(a.resetPreferences)},
		{Pattern: "GET /api/sessions", Handler: plugin.Handle(a.sessions)},
		{Pattern: "DELETE /api/sessions", Handler: plugin.Handle(a.signOutOthers)},
		{Pattern: "DELETE /api/sessions/{id}", Handler: plugin.Handle(a.signOutSession)},
		{Pattern: "GET /api/prompts", Handler: plugin.Handle(a.prompts)},
		{Pattern: "POST /api/prompts", Handler: plugin.Handle(a.likePrompt)},
		{Pattern: "PATCH /api/prompts/{id}", Handler: plugin.Handle(a.pinPrompt)},
		{Pattern: "DELETE /api/prompts/{id}", Handler: plugin.Handle(a.forgetPrompt)},
		{Pattern: "DELETE /api/prompts", Handler: plugin.Handle(a.clearPrompts)},
		{Pattern: "GET /api/settings/deployment", Handler: plugin.Handle(a.deploymentSettings)},
		{Pattern: "GET /api/settings/work", Handler: plugin.Handle(a.workDefaults)},
		{Pattern: "PUT /api/admin/work", Handler: plugin.Handle(a.saveWorkDefaults)},
	}
	if a.Settings != nil {
		routes = append(routes, []Route{
			{Pattern: "GET /api/admin/settings", Handler: plugin.Handle(a.appSettings)},
			{Pattern: "PUT /api/admin/settings/{key}", Handler: plugin.Handle(a.setAppSetting)},
			{Pattern: "GET /api/settings/export", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.exportSettings)},
			{Pattern: "POST /api/admin/restart", Handler: plugin.HandleStatus(http.StatusAccepted, a.restart)},
			{Pattern: "POST /api/admin/setup", Handler: plugin.Handle(a.finishSetup)},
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
		if revalidated[route.Pattern] {
			serve = revalidate(serve)
		}
		mux.HandleFunc(route.Pattern, serve)
	}
	mux.HandleFunc(radianceProxyPrefix, a.authenticated(a.radianceRedirect))
	mux.HandleFunc(radianceProxyPrefix+"/", a.authenticated(a.radianceProxy(a.Radiance.Proxy(radianceProxyPrefix))))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		plugin.Problem(w, http.StatusNotFound, "API route not found")
	})
	mux.HandleFunc("/", webHandler(frontend.Files))
	shrunk := compressed(mux)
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
		// The build compresses the web app's own files.
		if strings.HasPrefix(r.URL.Path, "/api/") {
			shrunk.ServeHTTP(w, r)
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

func ping(context.Context, accounts.Account, plugin.None) (pong, error) { return pong{"ok"}, nil }

type sessionKey struct{}

// sessionOf is the session a signed-in request came with, for a call that needs more than its account.
func sessionOf(ctx context.Context) auth.Session {
	session, _ := ctx.Value(sessionKey{}).(auth.Session)
	return session
}

// meantForAnother reports whether a request came from a page of Studio's that loaded for an account
// other than the one now signed in. A browser's tabs share one session, so a tab left open while
// another signs in as someone else would save its text, and all else, as them. The web app sends the
// number of its page's account with every request, in a header or, as an event stream can't set any,
// in its address. It is for the web app's sake and no permission check: it never chooses the
// account, and a request without it, such as an image's or a script's, is served as its session's.
func meantForAnother(r *http.Request, account int64) bool {
	meant := r.Header.Get("Studio-Account")
	if meant == "" {
		meant = r.URL.Query().Get("studio-account")
	}
	return meant != "" && meant != strconv.FormatInt(account, 10)
}

func (a API) authenticated(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		session, err := a.Auth.Authenticate(w, r)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			plugin.Problem(w, http.StatusUnauthorized, "Sign in to Studio")
		case err != nil:
			plugin.Internal(w, err)
		case meantForAnother(r, session.Account.ID):
			plugin.JSON(w, http.StatusConflict, map[string]any{"error": "Studio is signed in as someone else", "code": "other-account", "account": session.Account.ID})
		default:
			a.Background.Touch()
			ctx := plugin.WithSession(context.WithValue(r.Context(), sessionKey{}, session), session.Key)
			next(w, r.WithContext(fleet.ShowLoads(radiance.WithTrace(ctx), a.Events.Publish, a.Radiance, a.DB, session.Account)))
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

// itemError names a missing record as an item.
func itemError(err error) error { return plugin.Missing(err, "Item not found") }

// pageQuery is the place and size of a listing's page.
type pageQuery struct {
	Cursor string `json:"-" query:"cursor"`
	Limit  string `json:"-" query:"limit"`
}

// before is the ID the page's items come before, with its size.
func (q pageQuery) before() (id int64, limit int, err error) {
	id = math.MaxInt64
	if q.Cursor != "" {
		if id, err = positive(q.Cursor); err != nil {
			return 0, 0, plugin.ToolError{Message: "Invalid cursor"}
		}
	}
	limit, err = q.limit()
	return id, limit, err
}

func (q pageQuery) limit() (int, error) {
	if q.Limit == "" {
		return 50, nil
	}
	n, err := positive(q.Limit)
	if err != nil || n > 100 {
		return 0, plugin.ToolError{Message: "Limit must be between 1 and 100"}
	}
	return int(n), nil
}

type listPage[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"nextCursor,omitempty"`
}

// pageOf is a page of items read one past its limit.
func pageOf[T any](items []T, limit int, key func(T) int64) listPage[T] {
	if len(items) <= limit {
		return listPage[T]{Items: items}
	}
	return listPage[T]{Items: items[:limit], NextCursor: strconv.FormatInt(key(items[limit-1]), 10)}
}

// me is the signed-in account and what the web app starts from.
type me struct {
	accounts.Account
	EnabledPlugins []string `json:"enabledPlugins"`
	// Password says the account signs in with a password, which it can change.
	Password bool `json:"password"`
	// Setup opens the setup steps, for the first administrator of a new Studio.
	Setup   bool   `json:"setup"`
	Updates bool   `json:"updates,omitempty"`
	Version string `json:"version"`
}

func (a API) me(ctx context.Context, account accounts.Account, _ plugin.None) (me, error) {
	password, err := a.Auth.HasPassword(ctx, account.ID)
	if err != nil {
		return me{}, err
	}
	setup, err := a.needsSetup(ctx, account)
	return me{account, a.pluginNames, password, setup, account.Role == accounts.Administrator && a.Updater != nil, a.Version}, err
}

type displayName struct {
	Name string `json:"name"`
}

func (a API) updateMe(ctx context.Context, account accounts.Account, in displayName) (accounts.Account, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > accounts.MaxAccountName {
		return accounts.Account{}, plugin.ToolError{Message: "Provide a display name of up to 128 characters"}
	}
	// Someone who signs in with a password is shown by the name they sign in with.
	if password, err := a.Auth.HasPassword(ctx, account.ID); err != nil {
		return accounts.Account{}, itemError(err)
	} else if password {
		return accounts.Account{}, plugin.Refuse(http.StatusConflict, "Change your username in Settings instead")
	}
	account, err := a.DB.Accounts.RenameAccount(ctx, account.ID, name)
	if err != nil {
		return accounts.Account{}, itemError(err)
	}
	a.notifyAccess(ctx, accounts.AccountChanged, account.ID, "")
	return account, nil
}
