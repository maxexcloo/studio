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

func (a API) Handler() http.Handler {
	for id, part := range a.Plugins {
		if !part.Core {
			a.pluginNames = append(a.pluginNames, id)
		}
	}
	slices.Sort(a.pluginNames)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/ping", func(w http.ResponseWriter, r *http.Request) {
		plugin.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/auth/login", a.Auth.Login)
	mux.HandleFunc("GET /api/auth/callback", a.Auth.Callback)
	mux.HandleFunc("GET /api/sign-in", a.signIn)
	mux.HandleFunc("POST /api/sign-in", a.password)
	mux.HandleFunc("POST /api/sign-in/set-up", a.setUp)
	mux.HandleFunc("PUT /api/me/password", a.authenticated(a.changePassword))
	mux.HandleFunc("PUT /api/me/username", a.authenticated(a.changeUsername))
	mux.HandleFunc("POST /api/auth/logout", a.logout)
	mux.HandleFunc("GET /api/me", a.authenticated(a.me))
	mux.HandleFunc("PATCH /api/me", a.authenticated(a.updateMe))
	mux.HandleFunc("GET /api/models", a.authenticated(a.models))
	mux.HandleFunc("GET /api/models/times", a.authenticated(a.modelTimes))
	mux.HandleFunc("POST /api/jobs", a.authenticated(a.createJob))
	mux.HandleFunc("POST /api/jobs/check", a.authenticated(a.checkJob))
	mux.HandleFunc("GET /api/jobs", a.authenticated(a.listJobs))
	mux.HandleFunc("GET /api/jobs/{id}", a.authenticated(a.job))
	mux.HandleFunc("GET /api/jobs/{id}/settings", a.authenticated(a.jobSettings))
	mux.HandleFunc("GET /api/jobs/{id}/previews/{index}", a.authenticated(a.preview))
	mux.HandleFunc("DELETE /api/jobs/{id}", a.authenticated(a.cancelJob))
	mux.HandleFunc("GET /api/upscale", a.authenticated(a.upscaleOptions))
	mux.HandleFunc("GET /api/audio/voices", a.authenticated(a.voices))
	mux.HandleFunc("GET /api/media", a.authenticated(a.listMedia))
	mux.HandleFunc("GET /api/media/{id}", a.authenticated(a.getMedia))
	mux.HandleFunc("DELETE /api/media/{id}", a.authenticated(a.deleteMedia))
	mux.HandleFunc("GET /api/media/{id}/file", a.authenticated(a.file))
	mux.HandleFunc("GET /api/media/{id}/thumb", a.authenticated(a.thumb))
	mux.HandleFunc("GET /api/media/{id}/waveform", a.authenticated(a.waveform))
	mux.HandleFunc("POST /api/media/{id}/mask", a.authenticated(a.mask))
	mux.HandleFunc("PATCH /api/media/{id}", a.authenticated(a.editMedia))
	mux.HandleFunc("PUT /api/media/{id}/verdict", a.authenticated(a.verdict))
	mux.HandleFunc("PUT /api/media/{id}/upscale", a.authenticated(a.showUpscale))
	mux.HandleFunc("DELETE /api/media/{id}/verdict", a.authenticated(a.verdict))
	mux.HandleFunc("POST /api/media/{id}/report", a.authenticated(a.report))
	mux.HandleFunc("GET /api/media/{id}/derived", a.authenticated(a.derived))
	mux.HandleFunc("GET /api/media/{id}/versions", a.authenticated(a.versions))
	mux.HandleFunc("GET /api/media/{id}/upscales", a.authenticated(a.upscales))
	mux.HandleFunc("GET /api/sets", a.authenticated(a.listSets))
	mux.HandleFunc("PUT /api/sets/{set}", a.authenticated(a.updateSet))
	mux.HandleFunc("GET /api/characters", a.authenticated(a.characters))
	mux.HandleFunc("GET /api/characters/cards", a.authenticated(a.characterCards))
	mux.HandleFunc("POST /api/characters", a.authenticated(a.characters))
	mux.HandleFunc("PUT /api/characters/{id}", a.authenticated(a.characters))
	mux.HandleFunc("DELETE /api/characters/{id}", a.authenticated(a.characters))
	mux.HandleFunc("GET /api/gallery/views", a.authenticated(a.views))
	mux.HandleFunc("POST /api/gallery/views", a.authenticated(a.views))
	mux.HandleFunc("PUT /api/gallery/views/{view}", a.authenticated(a.views))
	mux.HandleFunc("DELETE /api/gallery/views/{view}", a.authenticated(a.views))
	mux.HandleFunc("GET /api/admin", a.authenticated(a.admin))
	mux.HandleFunc("POST /api/admin/accounts", a.authenticated(a.adminAccount))
	mux.HandleFunc("PATCH /api/admin/accounts/{id}", a.authenticated(a.adminAccount))
	mux.HandleFunc("DELETE /api/admin/accounts/{id}", a.authenticated(a.adminAccount))
	mux.HandleFunc("POST /api/admin/groups", a.authenticated(a.adminGroup))
	mux.HandleFunc("PUT /api/admin/groups/{group}", a.authenticated(a.adminGroup))
	mux.HandleFunc("DELETE /api/admin/groups/{group}", a.authenticated(a.adminGroup))
	mux.HandleFunc("PUT /api/admin/default-group", a.authenticated(a.adminDefault))
	if a.Settings != nil {
		mux.HandleFunc("GET /api/admin/settings", a.account(plugin.Handle(a.appSettings)))
		mux.HandleFunc("PUT /api/admin/settings/{key}", a.account(plugin.Handle(a.setAppSetting)))
		mux.HandleFunc("GET /api/settings/export", a.authenticated(a.exportSettings))
		mux.HandleFunc("POST /api/admin/restart", a.account(plugin.HandleStatus(http.StatusAccepted, a.restart)))
		mux.HandleFunc("POST /api/admin/setup", a.authenticated(a.finishSetup))
	}
	mux.HandleFunc("GET /api/admin/update", a.account(plugin.Handle(a.updateStatus)))
	mux.HandleFunc("POST /api/admin/update/check", a.account(plugin.Handle(a.checkUpdate)))
	mux.HandleFunc("POST /api/admin/update", a.account(plugin.HandleStatus(http.StatusAccepted, a.applyUpdate)))
	mux.HandleFunc("PUT /api/me/features", a.authenticated(a.personalFeatures))
	mux.HandleFunc("GET /api/events", a.authenticated(a.stream))
	mux.HandleFunc("GET /api/ready", a.ready)
	mux.HandleFunc("GET /api/diagnostics", a.account(plugin.Handle(a.diagnostics)))
	mux.HandleFunc("GET /api/services/status", a.account(plugin.Handle(a.servicesStatus)))
	mux.HandleFunc("GET /api/usage-statistics", a.account(plugin.Handle(a.usage)))
	mux.HandleFunc("GET /api/stats", a.account(plugin.Handle(a.stats)))
	mux.HandleFunc("POST /api/estimate", a.authenticated(a.estimate))
	mux.HandleFunc("GET /api/queue", a.authenticated(a.queueState))
	mux.HandleFunc("PUT /api/queue", a.authenticated(a.pauseQueue))
	mux.HandleFunc("DELETE /api/queue/failed", a.authenticated(a.clearFailed))
	mux.HandleFunc("POST /api/queue/retry-failed", a.authenticated(a.retryFailed))
	mux.HandleFunc("POST /api/queue/cancel", a.authenticated(a.stopAll))
	mux.HandleFunc("POST /api/queue/groups/{group}/pause", a.authenticated(a.pauseGroup))
	mux.HandleFunc("POST /api/queue/groups/{group}/resume", a.authenticated(a.resumeGroup))
	mux.HandleFunc("POST /api/queue/groups/{group}/cancel", a.authenticated(a.cancelGroup))
	mux.HandleFunc("POST /api/queue/groups/{group}/cancel-waiting", a.authenticated(a.cancelWaitingGroup))
	mux.HandleFunc("POST /api/queue/groups/{group}/retry-failed", a.authenticated(a.retryFailedGroup))
	mux.HandleFunc("DELETE /api/queue/groups/{group}/failed", a.authenticated(a.clearFailedGroup))
	mux.HandleFunc("PUT /api/queue/groups/{group}/speed", a.authenticated(a.setGroupSpeed))
	mux.HandleFunc("PUT /api/admin/queue", a.authenticated(a.holdQueue))
	mux.HandleFunc("GET /api/admin/paused-models", a.authenticated(a.pausedModels))
	mux.HandleFunc("DELETE /api/admin/paused-models", a.authenticated(a.pausedModels))
	mux.HandleFunc("POST /api/admin/services/{service}/pause", a.authenticated(a.pauseService))
	mux.HandleFunc("POST /api/admin/services/{service}/resume", a.authenticated(a.resumeService))
	mux.HandleFunc("POST /api/admin/services/{service}/stop", a.authenticated(a.stopService))
	mux.HandleFunc("GET /api/admin/cards", a.authenticated(a.cards))
	mux.HandleFunc("GET /api/admin/performance", a.account(plugin.Handle(a.performance)))
	mux.HandleFunc("GET /api/admin/benchmarks", a.account(plugin.Handle(a.listBenchmarks)))
	mux.HandleFunc("GET /api/admin/benchmarks/{id}", a.authenticated(a.benchmarkDetails))
	mux.HandleFunc("POST /api/admin/benchmarks", a.authenticated(a.addBenchmark))
	mux.HandleFunc("DELETE /api/admin/benchmarks/{id}", a.account(plugin.Handle(a.deleteBenchmark)))
	mux.HandleFunc("POST /api/admin/benchmarks/run", a.account(plugin.HandleStatus(http.StatusAccepted, a.runBenchmark)))
	mux.HandleFunc("DELETE /api/admin/benchmarks/run", a.account(plugin.Handle(a.stopBenchmark)))
	mux.HandleFunc("GET /api/admin/jobs", a.authenticated(a.adminJobs))
	mux.HandleFunc("POST /api/admin/jobs", a.authenticated(a.adminJobs))
	mux.HandleFunc("POST /api/jobs/{id}/retry", a.authenticated(a.retryJob))
	mux.HandleFunc("POST /api/jobs/{id}/local", a.authenticated(a.runLocally))
	mux.HandleFunc("POST /api/jobs/{id}/smaller", a.authenticated(a.retrySmaller))
	mux.HandleFunc("PATCH /api/queue/position", a.authenticated(a.moveJobs))
	mux.HandleFunc("POST /share", a.shareTarget)
	mux.HandleFunc("GET /api/gallery/export", a.authenticated(a.export))
	mux.HandleFunc("POST /api/media/import", a.authenticated(a.uploadMedia))
	mux.HandleFunc("POST /api/media/import/url", a.authenticated(a.importURL))
	mux.HandleFunc("GET /api/media/{id}/frame", a.authenticated(a.frame))
	mux.HandleFunc("GET /api/media/{id}/gif", a.authenticated(a.gif))
	mux.HandleFunc("POST /api/media/{id}/frames", a.authenticated(a.keepFrame))
	mux.HandleFunc("POST /api/media/{id}/video-edit", a.authenticated(a.videoEdit))
	mux.HandleFunc("GET /api/reference-assets", a.authenticated(a.listReferences))
	mux.HandleFunc("POST /api/reference-assets/from-gallery", a.authenticated(a.referenceRoutes))
	mux.HandleFunc("POST /api/reference-assets/upload", a.authenticated(a.uploadReference))
	mux.HandleFunc("GET /api/reference-assets/{id}/file", a.authenticated(a.referenceFile))
	mux.HandleFunc("GET /api/gallery/owners", a.authenticated(a.owners))
	mux.HandleFunc("GET /api/admin/accounts/{id}/work", a.account(plugin.Handle(a.accountWork)))
	mux.HandleFunc("PATCH /api/admin/accounts/{id}/work", a.account(plugin.Handle(a.setAccountWork)))
	mux.HandleFunc("DELETE /api/admin/accounts/{id}/gallery", a.authenticated(a.deleteGallery))
	mux.HandleFunc("GET /api/gallery/timeline", a.authenticated(a.timeline))
	mux.HandleFunc("GET /api/gallery/counts", a.authenticated(a.pageCounts))
	mux.HandleFunc("GET /api/gallery/filters", a.authenticated(a.facets))
	mux.HandleFunc("GET /api/gallery/tags", a.authenticated(a.tags))
	mux.HandleFunc("GET /api/admin/gallery/descriptions", a.authenticated(a.descriptions))
	mux.HandleFunc("GET /api/admin/assistant", a.authenticated(a.assistantStatus))
	mux.HandleFunc("GET /api/admin/connections", a.account(plugin.Handle(a.connections)))
	mux.HandleFunc("GET /api/admin/connections/health", a.account(plugin.Handle(a.connectionsHealth)))
	mux.HandleFunc("POST /api/admin/radiance/test", a.authenticated(a.testRadiance))
	mux.HandleFunc("GET /api/admin/radiance/history", a.authenticated(a.radianceHistory))
	mux.HandleFunc(radianceProxyPrefix, a.authenticated(a.radianceRedirect))
	mux.HandleFunc(radianceProxyPrefix+"/", a.authenticated(a.radianceProxy(a.Radiance.Proxy(radianceProxyPrefix))))
	mux.HandleFunc("POST /api/admin/gallery/descriptions", a.authenticated(a.descriptions))
	mux.HandleFunc("GET /api/gallery/collections", a.authenticated(a.collections))
	mux.HandleFunc("POST /api/gallery/collections", a.authenticated(a.collections))
	mux.HandleFunc("PUT /api/gallery/collections/{collection}", a.authenticated(a.collections))
	mux.HandleFunc("DELETE /api/gallery/collections/{collection}", a.authenticated(a.collections))
	mux.HandleFunc("POST /api/gallery/collections/{collection}/media", a.authenticated(a.collectionMedia))
	mux.HandleFunc("DELETE /api/gallery/collections/{collection}/media", a.authenticated(a.collectionMedia))
	mux.HandleFunc("PATCH /api/media/{id}/marks", a.authenticated(a.markMedia))
	mux.HandleFunc("POST /api/media/bulk", a.authenticated(a.bulkMedia))
	mux.HandleFunc("GET /api/preferences", a.authenticated(a.preferences))
	mux.HandleFunc("PATCH /api/preferences", a.authenticated(a.preferences))
	mux.HandleFunc("DELETE /api/preferences", a.authenticated(a.preferences))
	mux.HandleFunc("GET /api/sessions", a.authenticated(a.sessions))
	mux.HandleFunc("DELETE /api/sessions", a.authenticated(a.signOutOthers))
	mux.HandleFunc("DELETE /api/sessions/{id}", a.authenticated(a.sessions))
	mux.HandleFunc("GET /api/prompts", a.authenticated(a.prompts))
	mux.HandleFunc("POST /api/prompts", a.authenticated(a.prompts))
	mux.HandleFunc("PATCH /api/prompts/{id}", a.authenticated(a.prompts))
	mux.HandleFunc("DELETE /api/prompts/{id}", a.authenticated(a.prompts))
	mux.HandleFunc("DELETE /api/prompts", a.authenticated(a.prompts))
	mux.HandleFunc("GET /api/settings/deployment", a.authenticated(a.deploymentSettings))
	mux.HandleFunc("GET /api/settings/work", a.authenticated(a.workDefaults))
	mux.HandleFunc("PUT /api/admin/work", a.authenticated(a.workDefaults))

	for id, part := range a.Plugins {
		for _, mount := range part.Mounts {
			mux.Handle(mount.Pattern, mount.Handler)
		}
		prefix := "/api/plugins/" + id
		if part.Core {
			prefix = "/api/" + id
		}
		for _, route := range part.Routes {
			mux.HandleFunc(route.Method+" "+prefix+route.Path,
				a.authenticated(func(w http.ResponseWriter, r *http.Request, session auth.Session) {
					route.Handler(w, r, session.Account)
				}))
		}
	}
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

func (a API) authenticated(next handler) http.HandlerFunc {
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
			next(w, r.WithContext(radiance.WithLoading(r.Context(), func(model string) {
				a.Events.Publish(account, "model.loading", map[string]string{"model": model})
			})), session)
		}
	}
}

// account serves a route that needs only the session's account.
func (a API) account(next func(http.ResponseWriter, *http.Request, store.Account)) http.HandlerFunc {
	return a.authenticated(func(w http.ResponseWriter, r *http.Request, session auth.Session) { next(w, r, session.Account) })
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
