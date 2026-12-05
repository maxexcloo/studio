package taste

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var schema embed.FS

type Plugin struct{}

type embedder interface {
	Embed(context.Context, string, []string) ([][]float64, error)
}

type service struct {
	plugin.Services
	embedder
	model string
	wake  chan struct{}
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		EmbeddingModel string `yaml:"embedding-model"`
	}
	if err := plugin.Settings(settings, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if deps.Radiance == nil {
		return plugin.Contribution{}, errors.New("Taste requires Radiance")
	}
	if strings.TrimSpace(cfg.EmbeddingModel) == "" {
		return plugin.Contribution{}, errors.New("embedding-model is required")
	}
	s := &service{Services: deps, embedder: deps.Radiance, model: cfg.EmbeddingModel, wake: make(chan struct{}, 1)}
	migrations, _ := fs.Sub(schema, "migrations")
	wake := func(int64, any) { s.signal() }
	return plugin.Contribution{
		Observe: map[string]func(int64, any){
			"media.created": wake, "media.updated": wake, "media.restored": wake,
			"media.verdict": wake, "taste.changed": wake, "dream.card": s.dreamChanged, "legacy.imported": wake,
		},
		Tools: map[string]plugin.Tool{
			"taste": {Title: "Taste", Call: s.tasteTool("explain"), InputSchema: plugin.Schema("", ""),
				Description: "Explain what Studio has learnt from the user's ratings: what they like, what they pass over and from how many ratings."},
			"refresh_taste": {Title: "Refresh Taste", Mutates: true, Call: s.tasteTool("refresh"), InputSchema: plugin.Schema("", ""),
				Description: "Relearn the user's taste from their latest ratings now."},
			"reset_taste": {Title: "Reset Taste", Mutates: true, Destructive: true, MCPOnly: true, Call: s.tasteTool("reset"), InputSchema: plugin.Schema("", ""),
				Description: "Forget everything Studio learnt from the user's ratings. Only when the user asks."},
		},
		Migrations: migrations,
		Events:     []string{"changed", "vectors", "refreshing"},
		Tasks:      []func(context.Context){s.worker},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/explain", Handler: s.explain},
			{Method: "GET", Path: "/discover", Handler: s.discover},
			{Method: "POST", Path: "/refresh", Handler: s.refresh},
			{Method: "POST", Path: "/prompts", Handler: s.prompts},
			{Method: "POST", Path: "/rank", Handler: s.rank},
			{Method: "POST", Path: "/ratings", Handler: s.addRating},
			{Method: "DELETE", Path: "/ratings/{id}", Handler: s.undoRating},
			{Method: "GET", Path: "/profile", Handler: s.readProfile},
			{Method: "PATCH", Path: "/profile", Handler: s.editProfile},
			{Method: "POST", Path: "/reset", Handler: s.resetLearnt},
			{Method: "DELETE", Path: "/profile", Handler: s.clearProfile},
			{Method: "POST", Path: "/accounts/{id}/reset", Handler: s.resetOwner},
		},
	}, nil
}

type sample struct {
	id                         int64
	prompt, title, model, tags string
	kind, path, shape, caption string
	tagList, loras             []string
	weight                     float64
}

func (s *service) dreamChanged(_ int64, value any) {
	if payload, ok := value.(map[string]any); ok && payload["tasteChanged"] == true {
		s.signal()
	}
}

func (s *service) tasteTool(action string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		if err := plugin.Arguments(raw, &struct{}{}); err != nil {
			return nil, err
		}
		switch action {
		case "refresh":
			return plugin.Invoke(ctx, s.refresh, a, http.MethodPost, "/", nil, nil)
		case "reset":
			return plugin.Invoke(ctx, s.reset, a, http.MethodDelete, "/", nil, nil)
		}
		return s.explanation(ctx, a.ID)
	}
}
