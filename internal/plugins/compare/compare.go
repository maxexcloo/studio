// Package compare provides account-owned generation comparisons.
package compare

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Plugin struct{}

func (Plugin) Description() string {
	return "Compares one prompt across several models."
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
			{Method: "POST", Path: "/comparisons", Handler: s.run},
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
		Tools:   s.tools(),
		Compare: &plugin.Compare{Picks: picks},
	}, nil
}

// picks reads an account's picked winners for plugin.Compare. A variant comparing existing media
// stands for the job that made it.
func picks(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]plugin.Pick, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.picked_at,c.winner_id,(SELECT json_group_array(json_object('model',j.model,
		'request',json(j.request),'media',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))))
		FROM comparison_variants v JOIN jobs j ON j.id=coalesce(v.job_id,(SELECT job_id FROM media WHERE id=v.media_id)) WHERE v.comparison_id=c.id)
		FROM comparisons c JOIN media w ON w.id=c.winner_id WHERE c.account_id=? AND w.deleted_at IS NULL ORDER BY 1 DESC LIMIT ?`, account, limit)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (p plugin.Pick, err error) {
		var sides []byte
		if err := rows.Scan(&p.At, &p.Winner, &sides); err != nil {
			return p, err
		}
		return p, json.Unmarshal(sides, &p.Sides)
	})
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

func (s *service) providerFor(kind, model string) store.Provider {
	if s.Cloud != nil && s.Cloud.Generation != nil {
		if c, ok := s.Cloud.Generation(model); ok && c.Kind == kind {
			return store.ProviderCloud
		}
	}
	return queue.ReusedProvider(kind, model)
}
