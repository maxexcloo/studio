// Package compare provides account-owned generation comparisons.
package compare

import (
	"database/sql"
	"embed"
	"errors"
	"io/fs"
	"net/http"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Plugin struct{}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

type service struct {
	plugin.Services
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Compare has no plugin settings")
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
			{Method: "POST", Path: "/comparisons/{id}/variants/{position}/retry", Handler: s.retryVariant},
			{Method: "PUT", Path: "/comparisons/{id}/winner", Handler: s.winner},
		},
		Tools: s.tools(),
	}, nil
}

var errInput = errors.New("Invalid comparison input")
var errConflict = errors.New("Comparison is archived or has too many variants")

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

type change struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

func (s *service) changed(account, id int64, action string) {
	s.Publish(account, "changed", change{ID: id, Action: action})
}
