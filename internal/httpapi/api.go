// Package httpapi is Studio's HTTP API: every route of its own with those each plugin adds, the web app, the
// event stream and Radiance's dashboard. This package joins the parts and decides who comes in; what the routes
// of a subject do is that part's, a package of its own. Each imports only those before it, and none a plugin,
// which TestPartsImportOnlyThoseBefore checks:
//
//   - core: what every part asks and answers alike.
//   - serving: how answers leave: the web app, compression and revalidation.
//   - signin: the check before every route that needs an account, sessions, and signing in and out.
//
// A new route goes in the Routes of its part, and needs nothing more to be safe: Handler puts signin's check
// before every route but those in open, so its handler runs only for someone signed in, on a page that is their
// own. A handler for administrators says so itself, with core.Administrators. To serve a route to anyone at all
// is to add it to open, which nothing else can do. A plugin's Mounts are apart, as each signs its callers in by
// its own token. Every route is listed by who may ask it in who_may_ask_test.go, which fails until a new one is.
package httpapi

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/frontend"
	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/benchmark"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/serving"
	"github.com/maxexcloo/studio/internal/httpapi/signin"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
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

// open are Studio's own routes that need no account, or sign their caller in themselves: the only ones the
// check doesn't come before.
var open = map[string]bool{
	"GET /api/auth/callback":   true,
	"GET /api/auth/login":      true,
	"GET /api/auth/return":     true,
	"GET /api/ping":            true,
	"GET /api/ready":           true,
	"GET /api/sign-in":         true,
	"POST /api/auth/logout":    true,
	"POST /api/sign-in":        true,
	"POST /api/sign-in/set-up": true,
	"POST /share":              true,
}

// revalidated are the reads that seldom change, which a browser keeps and asks about again.
var revalidated = map[string]bool{
	"GET /api/gallery/filters":      true,
	"GET /api/library/items/{kind}": true,
	"GET /api/models":               true,
	"GET /api/preferences":          true,
}

// signin is the check before every route that needs an account, and the routes for signing in and out.
func (a API) signin() signin.API {
	return signin.API{Auth: a.Auth, DB: a.DB, Events: a.Events, Background: a.Background, Radiance: a.Radiance}
}

// ownRoutes are the routes no part serves.
func (a API) ownRoutes() []core.Route {
	routes := []core.Route{
		{Pattern: "GET /api/ping", Handler: plugin.Handle(ping)},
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
		{Pattern: "GET /api/ready", Handler: plugin.Handle(a.ready)},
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
		{Pattern: "POST /share", Handler: plugin.Public[plugin.Form, plugin.None]("redirect", a.shareTarget)},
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
		routes = append(routes, []core.Route{
			{Pattern: "GET /api/admin/settings", Handler: plugin.Handle(a.appSettings)},
			{Pattern: "PUT /api/admin/settings/{key}", Handler: plugin.Handle(a.setAppSetting)},
			{Pattern: "GET /api/settings/export", Handler: plugin.Raw[plugin.None, plugin.File]("binary", a.exportSettings)},
			{Pattern: "POST /api/admin/restart", Handler: plugin.HandleStatus(http.StatusAccepted, a.restart)},
			{Pattern: "POST /api/admin/setup", Handler: plugin.Handle(a.finishSetup)},
		}...)
	}
	return routes
}

// Routes are Studio's own routes, then each plugin's.
func (a API) Routes() []Route {
	var routes []Route
	for _, part := range [][]core.Route{a.signin().Routes(), a.ownRoutes()} {
		for _, route := range part {
			routes = append(routes, Route{Pattern: route.Pattern, Handler: route.Handler, open: open[route.Pattern]})
		}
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
	signedIn := a.signin().Required
	mux := http.NewServeMux()
	for _, route := range a.Routes() {
		serve := func(w http.ResponseWriter, r *http.Request) {
			route.Handler.Serve(w, r, signin.SessionOf(r.Context()).Account)
		}
		if !route.open {
			serve = signedIn(serve)
		}
		if revalidated[route.Pattern] {
			serve = serving.Revalidate(serve)
		}
		mux.HandleFunc(route.Pattern, serve)
	}
	mux.HandleFunc(radianceProxyPrefix, signedIn(a.radianceRedirect))
	mux.HandleFunc(radianceProxyPrefix+"/", signedIn(a.radianceProxy(a.Radiance.Proxy(radianceProxyPrefix))))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		plugin.Problem(w, http.StatusNotFound, "API route not found")
	})
	mux.HandleFunc("/", serving.Web(frontend.Files))
	shrunk := serving.Compressed(mux)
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
		return accounts.Account{}, core.ItemError(err)
	} else if password {
		return accounts.Account{}, plugin.Refuse(http.StatusConflict, "Change your username in Settings instead")
	}
	account, err := a.DB.Accounts.RenameAccount(ctx, account.ID, name)
	if err != nil {
		return accounts.Account{}, core.ItemError(err)
	}
	core.NotifyAccess(ctx, a.DB, a.Events.Publish, accounts.AccountChanged, account.ID, "")
	return account, nil
}
