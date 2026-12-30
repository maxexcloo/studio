package assistant

import (
	"context"
	"embed"
	"io/fs"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

//go:embed migrations/*.sql
var embedded embed.FS

// Plugin is the assistant, which every Studio runs.
type Plugin struct{}

// Core makes the assistant part of every Studio rather than a plugin.
func (Plugin) Core() bool { return true }

// References are where recreations name models, in the table that keeps its name from when it was Chat's.
func (Plugin) References() []plugin.Reference {
	return []plugin.Reference{
		{Kind: "model", Table: "chat_recreations", Column: "model", Merged: true},
	}
}

func (Plugin) Configure(deps plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	s := New(deps)
	migrations, err := fs.Sub(embedded, "migrations")
	if err != nil {
		return plugin.Contribution{}, err
	}
	return plugin.Contribution{
		Init: func(context.Context) error {
			deps.Queue.SetRewriters(s.rewriters)
			return nil
		},
		Migrations: migrations, Tools: s.tools(), Prepare: s.prepare, Expand: s.expand,
		Offers:  domains.Offers{Writer: s},
		Observe: map[string]func(int64, any){items.MediaCreated.Name(): s.PreloadNextSteps},
		Tasks:   []func(context.Context){s.Shutdown},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/models", Handler: handle(200, s.ServeModels)},
			{Method: "POST", Path: "", Handler: handle(200, s.ServeAssist)},
			{Method: "POST", Path: "/inspect", Handler: handle(200, s.ServeInspect)},
			{Method: "POST", Path: "/moodboard", Handler: handle(200, s.ServeMoodboard)},
			{Method: "POST", Path: "/trail-step", Handler: plugin.Raw[TrailStepInput, TrailStepStarted]("json", s.ServeTrailStep)},
			{Method: "GET", Path: "/next-steps/{id}", Handler: plugin.Raw[NextStepsQuery, NextStepsAnswer]("json", s.ServeNextSteps)},
			{Method: "GET", Path: "/recreate/{id}", Handler: plugin.Raw[RecreateQuery, RecreateAnswer]("json", s.ServeRecreate)},
			{Method: "POST", Path: "/animate", Handler: handle(202, s.ServeAnimate(true))},
			{Method: "POST", Path: "/animate/prompts", Handler: handle(200, s.ServeAnimate(false))},
			{Method: "POST", Path: "/edit", Handler: handle(202, s.ServeEdit)},
			{Method: "POST", Path: "/more", Handler: handle(202, s.More)},
		},
	}, nil
}

// handle serves a call as a route, answering the assistant's own errors.
func handle[In, Out any](status int, call plugin.Call[In, Out]) plugin.Handler {
	return plugin.HandleStatus(status, func(ctx context.Context, a accounts.Account, in In) (Out, error) {
		out, err := call(ctx, a, in)
		return out, Answer(err)
	})
}
