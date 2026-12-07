// Package compare provides account-owned generation comparisons.
package compare

import (
	"database/sql"
	"embed"
	"errors"
	"io/fs"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Plugin struct{}

type service struct {
	plugin.Services
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Compare has no plugin settings")
	}
	if deps.Queue == nil {
		return plugin.Contribution{}, errors.New("Compare requires the generation queue")
	}
	s := &service{deps}
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return plugin.Contribution{}, err
	}
	return plugin.Contribution{
		Migrations: files,
		Events:     []string{"changed"},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/comparisons", Handler: s.list},
			{Method: "POST", Path: "/comparisons", Handler: s.run},
			{Method: "GET", Path: "/comparisons/dream-kept", Handler: s.dreamKept},
			{Method: "POST", Path: "/comparisons/recreate", Handler: s.recreateOn},
			{Method: "GET", Path: "/comparisons/{id}", Handler: s.detail},
			{Method: "PATCH", Path: "/comparisons/{id}", Handler: s.edit},
			{Method: "DELETE", Path: "/comparisons/{id}", Handler: s.archive},
			{Method: "POST", Path: "/comparisons/{id}/restore", Handler: s.restore},
			{Method: "POST", Path: "/comparisons/{id}/again", Handler: s.again},
			{Method: "GET", Path: "/comparisons/{id}/recreate", Handler: s.recreate},
			{Method: "POST", Path: "/comparisons/{id}/variants", Handler: s.variants},
			{Method: "PUT", Path: "/comparisons/{id}/winner", Handler: s.winner},
		},
		Tools: s.tools(),
	}, nil
}

var errInput = errors.New("invalid comparison input")
var errConflict = errors.New("comparison is archived or has too many variants")

func respond(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, sql.ErrNoRows):
		plugin.Problem(w, http.StatusNotFound, "Comparison or media not found")
	case errors.Is(err, errInput), errors.Is(err, queue.ErrUnknownKind), errors.Is(err, queue.ErrInvalidJob), errors.Is(err, queue.ErrReference):
		plugin.Problem(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, errConflict):
		plugin.Problem(w, http.StatusConflict, err.Error())
	case errors.Is(err, queue.ErrDailyLimit):
		plugin.Problem(w, http.StatusTooManyRequests, err.Error())
	case errors.Is(err, store.ErrForbidden), errors.Is(err, store.ErrModelAccess), errors.As(err, new(store.FeatureError)):
		plugin.Problem(w, http.StatusForbidden, err.Error())
	default:
		plugin.Internal(w, err)
	}
	return false
}

func parseID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, http.StatusBadRequest, "Invalid comparison ID")
		return 0, false
	}
	return id, true
}

type change struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

func (s *service) changed(account, id int64, action string) {
	s.Publish(account, "changed", change{ID: id, Action: action})
}
