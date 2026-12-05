package cloud

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var migration embed.FS

type Plugin struct{}
type cloud struct {
	db     *store.Store
	client *remote.Client
	limit  int
	hosts  []string
}
type provider struct {
	*cloud
	kind string
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		URL   string   `yaml:"url"`
		Key   string   `yaml:"api-key-env"`
		Limit int      `yaml:"daily-limit"`
		Hosts []string `yaml:"media-hosts"`
	}
	if err := plugin.Settings(settings, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if cfg.Limit <= 0 {
		return plugin.Contribution{}, errors.New("daily-limit must be positive")
	}
	key, err := plugin.Env("api-key-env", cfg.Key)
	if err != nil {
		return plugin.Contribution{}, err
	}
	client, err := remote.New(cfg.URL, key, 90*time.Second)
	if err != nil {
		return plugin.Contribution{}, err
	}
	c := &cloud{deps.Store, client, cfg.Limit, cfg.Hosts}
	migrations, _ := fs.Sub(migration, "migrations")
	return plugin.Contribution{Migrations: migrations,
		Jobs: map[string]queue.Provider{"image": provider{c, "image"}, "video": provider{c, "video"}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: c.models},
			{Method: "GET", Path: "/usage", Handler: c.usage},
		},
	}, nil
}

func matches(kind, model string) bool {
	prefix := "grok-imagine-" + kind
	return model == prefix || strings.HasPrefix(model, prefix+"-")
}
func (p provider) Authorize(_ context.Context, a store.Account, model string) error {
	if !a.Access.Features["cloudModels"] {
		return store.ErrForbidden
	}
	if !matches(p.kind, model) {
		return store.ErrModelAccess
	}
	return nil
}
func (p provider) Admit(ctx context.Context, tx *sql.Tx, j store.Job) error {
	var request struct {
		Prompt string
		N      *int
	}
	if json.Unmarshal(j.Request, &request) != nil || strings.TrimSpace(request.Prompt) == "" || (request.N != nil && *request.N != 1) {
		return fmt.Errorf("%w: cloud jobs require a prompt and make one result", queue.ErrInvalidJob)
	}
	day := time.UnixMilli(j.CreatedAt).UTC().Format(time.DateOnly)
	var n int
	err := tx.QueryRowContext(ctx, `INSERT INTO cloud_usage VALUES(?,?,1)
		ON CONFLICT(account_id,day) DO UPDATE SET count=count+1 WHERE count<?
		RETURNING count`, j.AccountID, day, p.limit).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return queue.ErrDailyLimit
	}
	return err
}
func (c *cloud) models(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["cloudModels"] {
		plugin.Problem(w, 403, "Your group does not grant cloud model access")
		return
	}
	var result struct{ Data []struct{ ID string } }
	if err := c.client.JSON(r.Context(), "GET", "/v1/models", nil, &result); err != nil {
		plugin.Problem(w, 502, "Could not load cloud models")
		return
	}
	items := []map[string]string{}
	for _, m := range result.Data {
		for _, kind := range []string{"image", "video"} {
			if matches(kind, m.ID) {
				items = append(items, map[string]string{"id": m.ID, "kind": "cloud." + kind})
			}
		}
	}
	plugin.JSON(w, 200, map[string]any{"data": items})
}
func (c *cloud) usage(w http.ResponseWriter, r *http.Request, a store.Account) {
	now := time.Now().UTC()
	day := now.Format(time.DateOnly)
	var used int
	err := c.db.Read(r.Context(), func(tx *sql.Tx) error {
		err := tx.QueryRowContext(r.Context(), "SELECT count FROM cloud_usage WHERE account_id=? AND day=?", a.ID, day).Scan(&used)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil {
		plugin.Internal(w, err)
		return
	}
	plugin.JSON(w, 200, map[string]any{"used": used, "limit": c.limit, "resetsAt": now.Truncate(24 * time.Hour).Add(24 * time.Hour)})
}
