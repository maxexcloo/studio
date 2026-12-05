package dream

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"io/fs"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var schema embed.FS

const bufferSize = 3

var errConflict = errors.New("the Dream card or settings changed")
var errQuota = errors.New("Dream daily quota reached")

type Plugin struct{}

type settings struct {
	ImageModels []string `yaml:"image-models"`
	VideoModels []string `yaml:"video-models"`
	ImageLimit  int      `yaml:"image-daily-limit"`
	VideoLimit  int      `yaml:"video-daily-limit"`
}

type service struct {
	plugin.Services
	settings
	scheduler
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if !deps.Enabled("taste") {
		return plugin.Contribution{}, errors.New("Dream requires the Taste plugin")
	}
	if len(cfg.ImageModels)+len(cfg.VideoModels) == 0 {
		return plugin.Contribution{}, errors.New("image-models or video-models is required")
	}
	if len(cfg.ImageModels) > 0 && cfg.ImageLimit <= 0 {
		return plugin.Contribution{}, errors.New("image-daily-limit is required")
	}
	if len(cfg.VideoModels) > 0 && cfg.VideoLimit <= 0 {
		return plugin.Contribution{}, errors.New("video-daily-limit is required")
	}
	s := &service{Services: deps, settings: cfg, scheduler: newScheduler()}
	migrations, _ := fs.Sub(schema, "migrations")
	return plugin.Contribution{
		Migrations: migrations, Events: []string{"state", "card", "quota"}, Tasks: []func(context.Context){s.worker},
		Observe: map[string]func(int64, any){"job.done": s.jobFinished, "job.failed": s.jobFinished, "job.cancelled": s.jobFinished},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/state", Handler: s.access(s.state)},
			{Method: "PUT", Path: "/settings", Handler: s.access(s.configure)},
			{Method: "GET", Path: "/cards", Handler: s.access(s.cards)},
			{Method: "GET", Path: "/history", Handler: s.access(s.history)},
			{Method: "POST", Path: "/pause", Handler: s.access(s.pause)},
			{Method: "POST", Path: "/resume", Handler: s.access(s.pause)},
			{Method: "POST", Path: "/retry", Handler: s.access(s.retry)},
			{Method: "PUT", Path: "/cards/{id}/verdict", Handler: s.access(s.verdict)},
			{Method: "DELETE", Path: "/cards/{id}/verdict", Handler: s.access(s.undo)},
			{Method: "POST", Path: "/accounts/{id}/quota", Handler: s.raise},
		},
	}, nil
}

func (s *service) access(handler func(http.ResponseWriter, *http.Request, store.Account)) func(http.ResponseWriter, *http.Request, store.Account) {
	return func(w http.ResponseWriter, r *http.Request, a store.Account) {
		if !a.Access.Features["dream"] {
			replyError(w, store.ErrForbidden)
			return
		}
		handler(w, r, a)
	}
}

func replyError(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, sql.ErrNoRows):
		plugin.Problem(w, 404, "Dream card or account not found")
	case errors.Is(err, errConflict):
		plugin.Problem(w, 409, err.Error())
	case errors.Is(err, errQuota):
		plugin.Problem(w, 429, err.Error())
	case errors.Is(err, store.ErrForbidden):
		plugin.Problem(w, 403, err.Error())
	default:
		plugin.Internal(w, err)
	}
	return false
}

func (s *service) jobFinished(account int64, value any) {
	if job, ok := value.(store.Job); ok && strings.HasPrefix(job.StagedSet, "dream:") {
		s.signal(account)
	}
}

func (s *service) models(kind string) []string {
	switch kind {
	case "image":
		return s.ImageModels
	case "video":
		return s.VideoModels
	}
	return nil
}

func members(format string) int {
	switch format {
	case "pair":
		return 2
	case "set":
		return 3
	}
	return 1
}
