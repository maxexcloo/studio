// Package compare provides account-owned generation comparisons.
package compare

import (
	"embed"
	"errors"
	"io/fs"

	"github.com/maxexcloo/studio/internal/plugin"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Plugin struct{}

func (Plugin) Description() string {
	return "Runs one prompt on several models and compares the results side by side."
}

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
			{Method: "GET", Path: "/comparisons/count", Handler: s.count},
			{Method: "GET", Path: "/comparisons/{id}", Handler: s.detail},
			{Method: "PATCH", Path: "/comparisons/{id}", Handler: s.edit},
			{Method: "DELETE", Path: "/comparisons/{id}", Handler: s.archive},
			{Method: "POST", Path: "/comparisons/{id}/restore", Handler: s.restore},
			{Method: "PUT", Path: "/comparisons/{id}/winner", Handler: s.pick},
			{Method: "POST", Path: "/comparisons/{id}/again", Handler: s.again},
			{Method: "GET", Path: "/comparisons/{id}/recreate", Handler: s.recreate},
			{Method: "POST", Path: "/comparisons/{id}/variants", Handler: s.variants},
			{Method: "POST", Path: "/comparisons/{id}/variants/{position}/retry", Handler: s.retryVariant},
		},
		Tools: s.tools(),
	}, nil
}

const notFound = "Comparison or media not found"

var errInput error = plugin.InputError("Invalid comparison input")
var errConflict error = plugin.ConflictError("Comparison is archived or has too many variants")

type change struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

func (s *service) changed(account, id int64, action string) {
	s.Publish(account, "changed", change{ID: id, Action: action})
}
