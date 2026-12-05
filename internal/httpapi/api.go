package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/frontend"
	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/legacy"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/push"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type API struct {
	Auth      *auth.Service
	DB        *store.Store
	Events    *events.Hub
	Media     *media.Files
	Gallery   *gallery.Service
	Queue     *queue.Queue
	Radiance  *radiance.Client
	PublicURL string
	Plugins   map[string]plugin.Contribution
	Push      *push.Service
	Legacy    *legacy.Syncer
	// ShareKey signs share links so they can be listed again; without it each link is shown once.
	ShareKey    []byte
	Version     string
	pluginNames []string
}

type handler func(http.ResponseWriter, *http.Request, auth.Session)

func (a API) Handler() http.Handler {
	a.pluginNames = slices.AppendSeq([]string{}, maps.Keys(a.Plugins))
	slices.Sort(a.pluginNames)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/ping", func(w http.ResponseWriter, r *http.Request) {
		send(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/auth/login", a.Auth.Login)
	mux.HandleFunc("GET /api/auth/callback", a.Auth.Callback)
	mux.HandleFunc("POST /api/auth/logout", a.logout)
	mux.HandleFunc("POST /api/auth/token", a.token)
	mux.HandleFunc("GET /api/me", a.authenticated(a.me))
	mux.HandleFunc("GET /api/models", a.authenticated(a.models))
	mux.HandleFunc("POST /api/jobs", a.authenticated(a.createJob))
	mux.HandleFunc("POST /api/jobs/check", a.authenticated(a.checkJob))
	mux.HandleFunc("GET /api/jobs", a.authenticated(a.listJobs))
	mux.HandleFunc("GET /api/jobs/{id}", a.authenticated(a.job))
	mux.HandleFunc("GET /api/jobs/{id}/previews/{index}", a.authenticated(a.preview))
	mux.HandleFunc("DELETE /api/jobs/{id}", a.authenticated(a.cancelJob))
	mux.HandleFunc("GET /api/upscale", a.authenticated(a.upscaleOptions))
	mux.HandleFunc("GET /api/media", a.authenticated(a.listMedia))
	mux.HandleFunc("GET /api/media/{id}", a.authenticated(a.getMedia))
	mux.HandleFunc("DELETE /api/media/{id}", a.authenticated(a.trashMedia))
	mux.HandleFunc("POST /api/media/{id}/restore", a.authenticated(a.restoreMedia))
	mux.HandleFunc("DELETE /api/media/{id}/purge", a.authenticated(a.purgeMedia))
	mux.HandleFunc("GET /api/media/{id}/file", a.authenticated(a.file(false)))
	mux.HandleFunc("GET /api/media/{id}/thumb", a.authenticated(a.file(true)))
	mux.HandleFunc("PATCH /api/media/{id}", a.authenticated(a.editMedia))
	mux.HandleFunc("PUT /api/media/{id}/verdict", a.authenticated(a.verdict))
	mux.HandleFunc("DELETE /api/media/{id}/verdict", a.authenticated(a.verdict))
	mux.HandleFunc("GET /api/media/{id}/versions", a.authenticated(a.versions))
	mux.HandleFunc("GET /api/sets", a.authenticated(a.listSets))
	mux.HandleFunc("GET /api/sets/{set}/media", a.authenticated(a.listMedia))
	mux.HandleFunc("PUT /api/sets/{set}", a.authenticated(a.titleSet))
	mux.HandleFunc("GET /api/gallery/views", a.authenticated(a.views))
	mux.HandleFunc("POST /api/gallery/views", a.authenticated(a.views))
	mux.HandleFunc("PUT /api/gallery/views/{view}", a.authenticated(a.views))
	mux.HandleFunc("DELETE /api/gallery/views/{view}", a.authenticated(a.views))
	mux.HandleFunc("GET /api/media/{id}/shares", a.authenticated(a.shares))
	mux.HandleFunc("POST /api/media/{id}/shares", a.authenticated(a.shares))
	mux.HandleFunc("DELETE /api/media/{id}/shares/{share}", a.authenticated(a.shares))
	mux.HandleFunc("GET /api/admin", a.authenticated(a.admin))
	mux.HandleFunc("POST /api/admin/accounts", a.authenticated(a.adminAccount))
	mux.HandleFunc("PATCH /api/admin/accounts/{id}", a.authenticated(a.adminAccount))
	mux.HandleFunc("DELETE /api/admin/accounts/{id}", a.authenticated(a.adminAccount))
	mux.HandleFunc("POST /api/admin/groups", a.authenticated(a.adminGroup))
	mux.HandleFunc("PUT /api/admin/groups/{group}", a.authenticated(a.adminGroup))
	mux.HandleFunc("DELETE /api/admin/groups/{group}", a.authenticated(a.adminGroup))
	mux.HandleFunc("PUT /api/admin/default-group", a.authenticated(a.adminDefault))
	mux.HandleFunc("PUT /api/admin/model-policy", a.authenticated(a.adminModelPolicy))
	mux.HandleFunc("PUT /api/me/features", a.authenticated(a.personalFeatures))
	mux.HandleFunc("GET /share/{token}", a.sharePage)
	mux.HandleFunc("GET /api/shares/{token}", a.publicShare)
	mux.HandleFunc("GET /api/shares/{token}/{part}", a.publicShare)
	mux.HandleFunc("GET /api/events", a.authenticated(a.stream))
	a.mountParity(mux)
	if a.Push != nil {
		mux.HandleFunc("GET /api/push/key", a.authenticated(a.pushKey))
		mux.HandleFunc("POST /api/push/apns", a.authenticated(a.registerAPNS))
		mux.HandleFunc("POST /api/push/seen", a.authenticated(a.pushSeen))
		mux.HandleFunc("GET /api/push/subscriptions", a.authenticated(a.pushDevices))
		mux.HandleFunc("POST /api/push/subscriptions", a.authenticated(a.pushDevices))
		mux.HandleFunc("DELETE /api/push/subscriptions/{id}", a.authenticated(a.pushDevices))
		mux.HandleFunc("GET /api/settings/notifications", a.authenticated(a.pushPreferences))
		mux.HandleFunc("PUT /api/settings/notifications", a.authenticated(a.pushPreferences))
	}
	if a.Legacy != nil {
		mux.HandleFunc("GET /api/admin/legacy-sync", a.authenticated(a.legacySync))
		mux.HandleFunc("POST /api/admin/legacy-sync", a.authenticated(a.legacySync))
	}

	for id, part := range a.Plugins {
		for _, mount := range part.Mounts {
			mux.Handle(mount.Pattern, mount.Handler)
		}
		for _, route := range part.Routes {
			mux.HandleFunc(route.Method+" /api/plugins/"+id+route.Path,
				a.authenticated(func(w http.ResponseWriter, r *http.Request, session auth.Session) {
					route.Handler(w, r, session.Account)
				}))
		}
	}
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		problem(w, http.StatusNotFound, "API route not found")
	})
	mux.HandleFunc("/", webHandler(frontend.Files))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/share/") {
			w.Header().Set("Referrer-Policy", "no-referrer")
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !a.sameOrigin(r) {
			problem(w, http.StatusForbidden, "Request must come from Studio's origin")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (a API) sameOrigin(r *http.Request) bool {
	if auth.Bearer(r) {
		return true
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		return origin == strings.TrimRight(a.PublicURL, "/")
	}
	switch r.Header.Get("Sec-Fetch-Site") {
	case "cross-site", "same-site":
		return false
	default:
		return true
	}
}

func (a API) authenticated(next handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		session, err := a.Auth.Authenticate(w, r)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			problem(w, http.StatusUnauthorized, "Sign in to Studio")
		case err != nil:
			internal(w, err)
		default:
			account := session.Account.ID
			next(w, r.WithContext(radiance.WithLoading(r.Context(), func(model string) {
				a.Events.Publish(account, "model.loading", map[string]string{"model": model})
			})), session)
		}
	}
}

func (a API) logout(w http.ResponseWriter, r *http.Request) {
	key := a.Auth.SessionKey(r)
	if err := a.Auth.Logout(w, r); err != nil {
		internal(w, err)
		return
	}
	a.Events.Disconnect(key)
	w.WriteHeader(http.StatusNoContent)
}

func (a API) token(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Code         string `json:"code"`
		CodeVerifier string `json:"codeVerifier"`
	}
	if !decode(w, r, &input) {
		return
	}
	token, err := a.Auth.Redeem(r.Context(), input.Code, input.CodeVerifier)
	if errors.Is(err, auth.ErrCode) {
		problem(w, http.StatusBadRequest, "Sign-in code is invalid or expired")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	send(w, http.StatusOK, struct {
		Token string `json:"token"`
	}{token})
}

func send(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func problem(w http.ResponseWriter, status int, message string) {
	send(w, status, map[string]string{"error": message})
}

func internal(w http.ResponseWriter, err error) {
	slog.Error("Studio HTTP request", "error", err)
	problem(w, http.StatusInternalServerError, "Studio could not complete the request")
}

func lookup(w http.ResponseWriter, err error) bool {
	if errors.Is(err, sql.ErrNoRows) {
		problem(w, http.StatusNotFound, "Item not found")
	} else if err != nil {
		internal(w, err)
	}
	return err == nil
}

func positive(value string) (int64, error) {
	n, err := strconv.ParseInt(value, 10, 64)
	if err == nil && n < 1 {
		err = errors.New("expected positive integer")
	}
	return n, err
}

func id(w http.ResponseWriter, r *http.Request) (int64, bool) {
	n, err := positive(r.PathValue("id"))
	if err != nil {
		problem(w, http.StatusNotFound, "Item not found")
	}
	return n, err == nil
}

func pagination(w http.ResponseWriter, r *http.Request) (before int64, limit int, ok bool) {
	before, limit = math.MaxInt64, 50
	var err error
	if raw := r.URL.Query().Get("cursor"); raw != "" {
		before, err = positive(raw)
		if err != nil {
			problem(w, http.StatusBadRequest, "Invalid cursor")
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
		problem(w, http.StatusBadRequest, "Limit must be between 1 and 100")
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
	send(w, http.StatusOK, result)
}

func (a API) me(w http.ResponseWriter, r *http.Request, session auth.Session) {
	send(w, 200, struct {
		store.Account
		EnabledPlugins []string `json:"enabledPlugins"`
		Version        string   `json:"version"`
	}{session.Account, a.pluginNames, a.Version})
}
