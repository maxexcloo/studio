// Package compare provides account-owned generation comparisons.
package compare

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/database"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Plugin struct{}

func (Plugin) Description() string {
	return "Compares one prompt across several models."
}

// On runs the plugin unless the configuration turns it off.
func (Plugin) On() bool { return true }

// References are where Compare's tables name models.
func (Plugin) References() []plugin.Reference {
	return []plugin.Reference{
		{Kind: "model", Table: "comparison_variants", Column: "model"},
	}
}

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
		Routes: []plugin.Route{
			{Method: "POST", Path: "/comparisons", Handler: plugin.HandleStatus(http.StatusAccepted, s.run)},
			{Method: "GET", Path: "/comparisons/{id}", Handler: plugin.Handle(s.detail)},
			{Method: "PATCH", Path: "/comparisons/{id}", Handler: plugin.Handle(s.edit)},
			{Method: "DELETE", Path: "/comparisons/{id}", Handler: plugin.Handle(s.archive)},
			{Method: "POST", Path: "/comparisons/{id}/restore", Handler: plugin.Handle(s.restore)},
			{Method: "PUT", Path: "/comparisons/{id}/winner", Handler: plugin.Handle(s.pick)},
			{Method: "POST", Path: "/comparisons/{id}/again", Handler: plugin.HandleStatus(http.StatusAccepted, s.again)},
			{Method: "GET", Path: "/comparisons/{id}/recreate", Handler: plugin.Handle(s.recreate)},
			{Method: "POST", Path: "/comparisons/{id}/continue", Handler: plugin.HandleStatus(http.StatusAccepted, s.resume)},
			{Method: "POST", Path: "/comparisons/{id}/variants", Handler: plugin.HandleStatus(http.StatusAccepted, s.variants)},
			{Method: "POST", Path: "/comparisons/{id}/variants/{position}/retry", Handler: plugin.HandleStatus(http.StatusAccepted, s.retryVariant)},
		},
		Tools:  s.tools(),
		Offers: domains.Offers{Compare: offered{}},
	}, nil
}

// offered is what Compare offers the rest of Studio (domains.Compare).
type offered struct{}

func (offered) Picks(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]domains.Pick, error) {
	return picks(ctx, tx, account, limit)
}

// picks reads an account's picked winners for domains.Compare. A variant comparing existing media
// stands for the job that made it.
func picks(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]domains.Pick, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.picked_at,c.winner_id,(SELECT json_group_array(json_object('model',j.model,
		'request',json(j.request),'media',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))))
		FROM comparison_variants v JOIN jobs j ON j.id=coalesce(v.job_id,(SELECT job_id FROM media WHERE id=v.media_id)) WHERE v.comparison_id=c.id)
		FROM comparisons c JOIN media w ON w.id=c.winner_id WHERE c.account_id=? AND w.deleted_at IS NULL ORDER BY 1 DESC LIMIT ?`, account, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (p domains.Pick, err error) {
		var sides []byte
		if err := rows.Scan(&p.At, &p.Winner, &sides); err != nil {
			return p, err
		}
		return p, json.Unmarshal(sides, &p.Sides)
	})
}

// named is a route's comparison.
type named struct {
	ID int64 `json:"-" path:"id" label:"comparison"`
}

const notFound = "Comparison or media not found"

var errInput error = plugin.InputError("Invalid comparison input")
var errConflict error = plugin.ConflictError("Comparison is archived or has too many variants")

type change struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

var comparisonChanged = events.Of[change]("compare.changed")

func (s *service) changed(account, id int64, action string) {
	comparisonChanged.Publish(s.Publish, account, change{ID: id, Action: action})
}
