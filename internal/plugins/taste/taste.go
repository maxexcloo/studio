package taste

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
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
	model        string
	captionModel string
	wake         chan struct{}
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	var cfg struct {
		EmbeddingModel string `yaml:"embedding-model"`
		CaptionModel   string `yaml:"caption-model"`
	}
	if err := plugin.Settings(settings, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if deps.Radiance == nil || (cfg.CaptionModel != "" && deps.Media == nil) {
		return plugin.Contribution{}, errors.New("Taste requires Radiance and media storage for captions")
	}
	if strings.TrimSpace(cfg.EmbeddingModel) == "" {
		return plugin.Contribution{}, errors.New("embedding-model is required")
	}
	s := &service{Services: deps, embedder: deps.Radiance, model: cfg.EmbeddingModel, captionModel: cfg.CaptionModel, wake: make(chan struct{}, 1)}
	migrations, _ := fs.Sub(schema, "migrations")
	wake := func(int64, any) { s.signal() }
	return plugin.Contribution{
		Observe: map[string]func(int64, any){
			"media.created": wake, "media.updated": wake, "media.restored": wake,
			"media.verdict": wake, "taste.changed": wake, "dream.card": s.dreamChanged, "legacy.imported": wake,
		},
		Tools: map[string]plugin.Tool{"explain_taste": {
			Description: "Explain the Studio preferences learnt from your ratings.",
			InputSchema: json.RawMessage(`{"type":"object","additionalProperties":false}`),
			Call: func(ctx context.Context, a store.Account, _ json.RawMessage) (any, error) {
				return s.explanation(ctx, a.ID)
			},
		}},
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
	kind, path                 string
	weight                     float64
}

func (s sample) text() string {
	if s.prompt != "" {
		return s.prompt
	}
	return strings.TrimSpace(strings.Join([]string{s.title, s.tags}, " "))
}

func (s *service) dreamChanged(_ int64, value any) {
	if payload, ok := value.(map[string]any); ok && payload["tasteChanged"] == true {
		s.signal()
	}
}
