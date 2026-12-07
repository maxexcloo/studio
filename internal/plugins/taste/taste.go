package taste

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"sync"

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

	mu      sync.Mutex
	learnt  map[int64]learnt
	changes int
}

type settings struct {
	EmbeddingModel string `yaml:"embedding-model" app:"The Radiance embedding model Taste learns with."`
}

func (Plugin) Settings() any { return &settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := plugin.Settings(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if deps.Radiance == nil {
		return plugin.Contribution{}, errors.New("Taste requires Radiance")
	}
	if strings.TrimSpace(cfg.EmbeddingModel) == "" {
		return plugin.Contribution{}, errors.New("embedding-model is required")
	}
	s := &service{Services: deps, embedder: deps.Radiance, model: cfg.EmbeddingModel, wake: make(chan struct{}, 1),
		learnt: map[int64]learnt{}}
	migrations, _ := fs.Sub(schema, "migrations")
	wake := func(account int64, _ any) {
		s.stale(account)
		s.signal()
	}
	return plugin.Contribution{
		Observe: map[string]func(int64, any){
			"media.created": wake, "media.deleted": wake, "media.updated": wake, "media.restored": wake,
			"media.verdict": wake, "taste.changed": wake, "dream.card": s.dreamChanged,
		},
		Tools: map[string]plugin.Tool{
			"taste": {Title: "Taste", Call: s.tasteTool("explain"), InputSchema: plugin.Schema("", ""),
				Description: "Read the user's taste: their own preferences (notes, favourites, prefer-less, exclusions and per-area guidance) and what Studio has learnt from their ratings."},
			"edit_taste": {Title: "Edit Taste", Mutates: true, Call: s.editTasteTool, InputSchema: plugin.Schema(tasteEditSchema, ""),
				Description: "Change the user's taste preferences when they ask: notes, favourites, prefer-less, exclusions and per-area guidance. Only the fields given change."},
			"refresh_taste": {Title: "Refresh Taste", Mutates: true, Call: s.tasteTool("refresh"), InputSchema: plugin.Schema("", ""),
				Description: "Relearn the user's taste from their latest ratings now."},
			"reset_taste": {Title: "Reset Taste", Mutates: true, Destructive: true, MCPOnly: true, Call: s.tasteTool("reset"), InputSchema: plugin.Schema("", ""),
				Description: "Forget what Studio learnt from the user's ratings, keeping their own taste preferences. Only when the user asks."},
		},
		Migrations: migrations,
		Events:     []string{"changed", "vectors", "refreshing"},
		Tasks:      []func(context.Context){s.worker},
		Routes: []plugin.Route{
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

func (s *service) dreamChanged(account int64, value any) {
	if payload, ok := value.(map[string]any); ok && payload["tasteChanged"] == true {
		s.stale(account)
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
			return plugin.Invoke(ctx, s.resetLearnt, a, http.MethodPost, "/", nil, nil)
		}
		return s.profile(ctx, a.ID)
	}
}

const tasteMarks = `{"type":"object","additionalProperties":false,"description":"Lists to add to or remove from.","properties":{
"words":{"type":"array","items":{"type":"string"},"description":"Subjects or styles in a few words."},
"models":{"type":"array","items":{"type":"string"},"description":"Model IDs."},
"loras":{"type":"array","items":{"type":"string"},"description":"LoRA names."},
"shapes":{"type":"array","items":{"type":"string"},"description":"Aspect shapes."},
"tags":{"type":"array","items":{"type":"string"},"description":"Gallery tags."}}}`

const tasteEditSchema = `"notes":{"type":"string","description":"The user's taste notes, replacing the old ones."},
"favourites":{"type":"object","additionalProperties":false,"description":"Things to favour.","properties":{"add":` + tasteMarks + `,"remove":` + tasteMarks + `}},
"less":{"type":"object","additionalProperties":false,"description":"Things to prefer less.","properties":{"add":` + tasteMarks + `,"remove":` + tasteMarks + `}},
"exclusions":{"type":"object","additionalProperties":false,"description":"Things never to include.","properties":{"add":{"type":"array","items":{"type":"string"},"description":"Phrases to exclude."},"remove":{"type":"array","items":{"type":"string"},"description":"Phrases to allow again."}}},
"areas":{"type":"object","description":"Per area (dream, suggestions, writing, chats): whether taste applies and the guidance to follow.","additionalProperties":{"type":"object","additionalProperties":false,"properties":{"taste":{"type":"boolean","description":"Whether taste shapes this area."},"guidance":{"type":"string","description":"Guidance for this area."}}}}`

func (s *service) editTasteTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var edit preferenceEdit
	if err := plugin.Arguments(raw, &edit); err != nil {
		return nil, err
	}
	return plugin.Invoke(ctx, s.editProfile, a, http.MethodPatch, "/", nil, edit)
}
