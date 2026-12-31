// Package httpapi is what Studio itself serves: every route of its own with those each plugin adds, the web app,
// the event stream and Radiance's dashboard, and its own tools. This package joins the parts and decides who
// comes in; what a subject's routes and tools do is that part's, a package of its own. Each imports only those
// before it, and none a plugin, which TestPartsImportOnlyThoseBefore checks:
//
//   - core: what every part asks and answers alike.
//   - serving: how answers leave: the web app, compression and revalidation.
//   - signin: the check before every route that needs an account, sessions, and signing in and out.
//   - gallery: finding, marking and organising items.
//   - mediafiles: items' files, in and out.
//   - generate: asking for something to be made, and the models and characters to choose from.
//   - activity: the work under way, its queue and the services that run it.
//   - people: everyone here, their groups and what each may use, for an administrator.
//   - appsettings: Studio's own settings, setup, restart and updates.
//   - personal: one's own name, preferences, recent prompts and statistics.
//   - monitoring: how well Studio, Radiance and their connections are doing.
//
// What a person can do, Chat and MCP can too, so a part holds the tools for its subject beside its routes, in
// files named for them (tools.go), and Tools joins them. What tools share with every plugin's is internal/tools.
//
// A new route goes in the Routes of its part, and needs nothing more to be safe: Handler puts signin's check
// before every route but those in open, so its handler runs only for someone signed in, on a page that is their
// own. A handler for administrators says so itself, with core.Administrators. To serve a route to anyone at all
// is to add it to open, which nothing else can do. A plugin's Mounts are apart, as each signs its callers in by
// its own token. Every route is listed by who may ask it in who_may_ask_test.go, which fails until a new one is.
package httpapi

import (
	"context"
	"log/slog"
	"maps"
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
	gallerydomain "github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/activity"
	"github.com/maxexcloo/studio/internal/httpapi/appsettings"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/generate"
	"github.com/maxexcloo/studio/internal/httpapi/mediafiles"
	"github.com/maxexcloo/studio/internal/httpapi/monitoring"
	"github.com/maxexcloo/studio/internal/httpapi/people"
	"github.com/maxexcloo/studio/internal/httpapi/personal"
	"github.com/maxexcloo/studio/internal/httpapi/serving"
	"github.com/maxexcloo/studio/internal/httpapi/signin"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/updater"
	"github.com/maxexcloo/studio/internal/upkeep"
)

type API struct {
	Auth    *auth.Service
	DB      *store.Store
	Events  *events.Hub
	Media   *media.Files
	Gallery *gallerydomain.Service
	// Background learns when people use Studio; it may be nil.
	Background *upkeep.Background
	Queue      *queue.Queue
	Radiance   *radiance.Client
	// Assistant chooses the chat models Studio writes with; it may be nil.
	Assistant *choosing.Assistant
	PublicURL string
	Plugins   map[string]plugin.Contribution
	// Agent is studio-agent, beside Radiance or in-process; nil where Studio has none.
	Agent *agent.Client
	// Settings is nil where Studio runs without studio.yaml, as in tests.
	Settings *appsettings.Settings
	Version  string
	// Benchmarks is nil where Studio can't run them, as in tests.
	Benchmarks *benchmark.Runner
	// Updater is non-nil only when Studio runs as a writable standalone binary.
	Updater *updater.Updater
}

// Admin is the actions core tools share with their screens' routes.
func (a API) Admin() plugin.Admin {
	people, settings, monitoring := a.people(), a.appsettings(), a.monitoring()
	admin := plugin.Admin{Health: untyped(monitoring.Diagnostics), Usage: untyped(monitoring.Usage), Performance: untyped(monitoring.Performance),
		Connections: untyped(monitoring.Connections), ConnectionHealth: untyped(monitoring.AllConnectionsHealth), AccountWork: untyped(people.AccountWork), DeleteAccount: untyped(people.DeleteAccount),
		Status: untyped(a.activity().Services), Stats: untyped(a.personal().Stats), Export: a.mediafiles().Export}
	if a.Settings != nil {
		admin.Settings, admin.SetSetting, admin.Restart = settings.AppSettings, settings.SetAppSetting, untyped(settings.Restart)
	}
	if a.Benchmarks != nil {
		admin.Benchmarks, admin.RunBenchmark, admin.StopBenchmark, admin.DeleteBenchmark = untyped(monitoring.ListBenchmarks), untyped(monitoring.RunBenchmark), untyped(monitoring.StopBenchmark), untyped(monitoring.DeleteBenchmark)
	}
	if a.Updater != nil {
		admin.UpdateStatus, admin.CheckUpdate, admin.ApplyUpdate = untyped(settings.UpdateStatus), untyped(settings.CheckUpdate), untyped(settings.ApplyUpdate)
	}
	return admin
}

// untyped is an action whose answer a tool passes on as it is.
func untyped[In, Out any](call plugin.Call[In, Out]) plugin.Call[In, any] {
	return func(ctx context.Context, account accounts.Account, in In) (any, error) { return call(ctx, account, in) }
}

// partTools are the tools of each part that has any, no two of which may have one name.
var partTools = []func(plugin.Services) map[string]plugin.Tool{gallery.Tools, mediafiles.Tools, generate.Tools, activity.Tools, people.Tools, appsettings.Tools, personal.Tools, monitoring.Tools}

// Tools are Studio's own tools, which Chat and MCP offer beside the plugins', built on the services plugins get.
func Tools(on plugin.Services) map[string]plugin.Tool {
	all := map[string]plugin.Tool{}
	for _, tools := range partTools {
		maps.Copy(all, tools(on))
	}
	return all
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

// gallery is finding, marking and organising items.
func (a API) gallery() gallery.API {
	_, compare := a.Plugins["compare"]
	return gallery.API{DB: a.DB, Media: a.Media, Actions: gallery.Actions(gallerydomain.Actions{DB: a.DB, Files: a.Media, Publish: a.Events.Publish, Models: a.Gallery, Compare: compare},
		a.Radiance, a.Plugins["dream"].Dream)}
}

// mediafiles is items' files, in and out.
func (a API) mediafiles() mediafiles.API {
	return mediafiles.API{Auth: a.Auth, DB: a.DB, Media: a.Media, Radiance: a.Radiance, Gallery: a.gallery()}
}

// generation chooses models and makes jobs of requests. Its services don't say which plugins are on, so nothing the
// web app sends is held to Taste's Never rules, which are for what Chat and MCP ask.
func (a API) generation() generation.Service {
	return generation.Service{Services: plugin.Services{Store: a.DB, Media: a.Media, Radiance: a.Radiance, Queue: a.Queue, Assistant: a.Assistant, Cloud: a.Plugins["cloud"].Cloud}}
}

// generate is asking Studio to make something.
func (a API) generate() generate.API {
	return generate.API{DB: a.DB, Events: a.Events, Media: a.Media, Queue: a.Queue, Radiance: a.Radiance, Generation: a.generation()}
}

// activity is the work under way.
func (a API) activity() activity.API {
	_, cloud := a.Plugins["cloud"]
	_, dream := a.Plugins["dream"]
	return activity.API{DB: a.DB, Events: a.Events, Queue: a.Queue, Radiance: a.Radiance, Cloud: cloud, Dream: dream}
}

// pluginNames are the plugins that are on, A–Z, without the parts every Studio runs; nil where there are none.
func (a API) pluginNames() []string {
	var names []string
	for id, part := range a.Plugins {
		if !part.Core {
			names = append(names, id)
		}
	}
	slices.Sort(names)
	return names
}

// people is everyone who uses this Studio.
func (a API) people() people.API {
	return people.API{Auth: a.Auth, DB: a.DB, Events: a.Events, Media: a.Media, Queue: a.Queue}
}

// EraseDeleted finishes erasing the accounts a stop of Studio left partly erased, once, at start.
func (a API) EraseDeleted(ctx context.Context) { a.people().EraseDeleted(ctx) }

// appsettings is Studio's own settings.
func (a API) appsettings() appsettings.API {
	return appsettings.API{Agent: a.Agent, Assistant: a.Assistant, Auth: a.Auth, DB: a.DB, Events: a.Events, Generation: a.generation(), Radiance: a.Radiance,
		Settings: a.Settings, Updater: a.Updater, PublicURL: a.PublicURL, PluginNames: a.pluginNames()}
}

// PublishUpdate sends an updater status change to every administrator's event stream.
func (a API) PublishUpdate(ctx context.Context, status updater.Status) {
	a.appsettings().PublishUpdate(ctx, status)
}

// personal is what someone sets and sees for themselves.
func (a API) personal() personal.API {
	return personal.API{Auth: a.Auth, DB: a.DB, Events: a.Events, Settings: a.appsettings(), PluginNames: a.pluginNames(), Version: a.Version}
}

// monitoring is how well Studio and what it runs on are doing.
func (a API) monitoring() monitoring.API {
	return monitoring.API{Agent: a.Agent, Assistant: a.Assistant, Benchmarks: a.Benchmarks, DB: a.DB, Gallery: a.Gallery, Plugins: a.Plugins, Radiance: a.Radiance,
		Settings: a.Settings, PluginNames: a.pluginNames()}
}

// ownRoutes are the routes no part serves.
func (a API) ownRoutes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/ping", Handler: plugin.Handle(ping)},
		{Pattern: "GET /api/events", Handler: plugin.Raw[streamStart, plugin.EventStream]("event-stream", a.stream)},
		{Pattern: "GET /api/ready", Handler: plugin.Handle(a.ready)},
	}
}

// Routes are Studio's own routes, then each plugin's.
func (a API) Routes() []Route {
	var routes []Route
	for _, part := range [][]core.Route{a.signin().Routes(), a.gallery().Routes(), a.mediafiles().Routes(), a.generate().Routes(), a.activity().Routes(),
		a.people().Routes(), a.appsettings().Routes(), a.personal().Routes(), a.monitoring().Routes(), a.ownRoutes()} {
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
	monitoring, radianceAt := a.monitoring(), monitoring.RadianceProxyPrefix
	mux.HandleFunc(radianceAt, signedIn(monitoring.RadianceRedirect))
	mux.HandleFunc(radianceAt+"/", signedIn(monitoring.RadianceProxy(a.Radiance.Proxy(radianceAt))))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		plugin.Problem(w, http.StatusNotFound, "API route not found")
	})
	web := serving.Web(frontend.Files)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if a.Auth != nil {
			a.Auth.Open(w, r)
		}
		web(w, r)
	})
	shrunk := serving.Compressed(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == radianceAt || strings.HasPrefix(r.URL.Path, radianceAt+"/") {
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

type readiness struct {
	Ready bool `json:"ready"`
}

// ready answers whether Studio can do its work, which needs its data folder writable.
func (a API) ready(context.Context, accounts.Account, plugin.None) (readiness, error) {
	if err := a.Media.Writable(); err != nil {
		slog.Warn("Studio's data folder is not writable", "error", err)
		return readiness{}, plugin.Refuse(http.StatusServiceUnavailable, "Studio cannot write to its data folder")
	}
	return readiness{true}, nil
}

type pong struct {
	Status string `json:"status"`
}

func ping(context.Context, accounts.Account, plugin.None) (pong, error) { return pong{"ok"}, nil }
