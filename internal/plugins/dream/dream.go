// Package dream makes new work while Radiance is idle. It joins Dream's parts, which hold the work itself, to
// Studio: its routes, tools, settings and background loop.
package dream

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/migrations"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/upkeep"
)

type Plugin struct{}

func (Plugin) Description() string {
	return "Makes new work while Radiance is idle."
}

func (Plugin) On() bool { return true }

func (Plugin) Needs() []string { return []string{"taste"} }

// References are where Dream's tables name models and LoRAs.
func (Plugin) References() []plugin.Reference {
	return []plugin.Reference{
		{Kind: "model", Table: "dream_projects", Column: "options", Array: "$.models"},
		{Kind: "lora", Table: "dream_projects", Column: "options", Array: "$.loras"},
		{Kind: "lora", Table: "dream_projects", Column: "options", Array: "$.constraints.loras"},
	}
}

func (Plugin) Settings() any { return &wire.Settings{} }

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg wire.Settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if cfg.Override != "" && cfg.Override != "on" && cfg.Override != "off" {
		return plugin.Contribution{}, errors.New("override must be on or off")
	}
	from, to, err := config.Hours("window", cfg.Window)
	if err != nil {
		return plugin.Contribution{}, err
	}
	proposals, quality := core.NewScheduler(), core.NewScheduler()
	s := newService(&core.Service{Services: deps, Settings: cfg, Hours: upkeep.Window{From: from, To: to, Location: deps.Switches.Location}, Scheduler: core.NewScheduler(), Proposals: &proposals, Quality: &quality})
	tasks := []func(context.Context){s.worker.Loop, s.Shutdown}
	if deps.Switches.DreamProposals {
		tasks = append(tasks, func(ctx context.Context) { s.Proposals.Run(ctx, s.proposals.Startup, s.proposals.Step) })
	}
	if deps.Switches.DreamReviews {
		tasks = append(tasks, func(ctx context.Context) { s.Quality.Run(ctx, s.quality.Startup, s.quality.Step) })
	}
	return plugin.Contribution{
		Offers: domains.Offers{Dream: offered{s}},
		Tools:  s.tools(),
		Init: func(context.Context) error {
			deps.Queue.SetQuiet(cfg.Idle())
			deps.Queue.SetUpgradeHold(s.review.HoldsUpgrades)
			deps.Queue.SetDreamResumed(s.worker.Resumed)
			return nil
		},
		Migrations: migrations.Files, Tasks: tasks,
		Observe: map[string]func(int64, any){plugin.ChatDeleted.Name(): s.projects.ChatDeleted, jobs.JobDone.Name(): s.worker.JobFinished, jobs.JobFailed.Name(): s.worker.JobFinished, jobs.JobCancelled.Name(): s.worker.JobFinished,
			plugin.SavesChanged.Name(): s.worker.SavesChanged, plugin.TasteChanged.Name(): s.worker.TasteChanged,
			items.MediaDeleted.Name(): func(account int64, _ any) { s.Signal(account) }, items.MediaVerdict.Name(): func(account int64, _ any) { s.Signal(account) },
			items.MediaMarked.Name(): s.proposals.ObserveMark, items.MediaEmbedded.Name(): func(account int64, _ any) { s.Signal(account) }, settings.WorkSaved.Name(): func(account int64, _ any) {
				s.Signal(account)
				s.Quality.Signal(account)
			}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/state", Handler: plugin.Handle(guard(s.deck.State))},
			{Method: "GET", Path: "/count", Handler: plugin.Handle(guard(s.deck.CardCounts))},
			{Method: "GET", Path: "/like-rates", Handler: plugin.Handle(guard(s.deck.LikeRates))},
			{Method: "GET", Path: "/source-rates", Handler: plugin.Handle(guard(s.deck.SourceRates))},
			{Method: "GET", Path: "/morning", Handler: plugin.Handle(guard(s.deck.Morning))},
			{Method: "GET", Path: "/estimate", Handler: plugin.Handle(s.deck.Estimate)},
			{Method: "GET", Path: "/quality", Handler: plugin.Handle(s.quality.Report)},
			{Method: "POST", Path: "/visit", Handler: plugin.Handle(guard(s.deck.Visit))},
			{Method: "PUT", Path: "/allocation", Handler: plugin.Handle(guard(s.SetAllocation))},
			{Method: "POST", Path: "/reset-limit", Handler: plugin.Handle(guard(s.ResetLimit))},
			{Method: "GET", Path: "/projects", Handler: plugin.Handle(guard(s.projects.Projects))},
			{Method: "POST", Path: "/projects", Handler: plugin.HandleStatus(http.StatusCreated, guard(s.projects.CreateProject))},
			{Method: "GET", Path: "/projects/{id}", Handler: plugin.Handle(guard(s.projects.Project))},
			{Method: "PUT", Path: "/projects/{id}", Handler: plugin.Handle(guard(s.projects.EditProject))},
			{Method: "GET", Path: "/projects/{id}/changes", Handler: plugin.Handle(guard(s.projects.ProjectChanges))},
			{Method: "DELETE", Path: "/projects/{id}", Handler: plugin.Handle(guard(s.projects.ArchiveProject))},
			{Method: "POST", Path: "/projects/{id}/undo", Handler: plugin.Handle(guard(s.projects.UndoProject))},
			{Method: "GET", Path: "/projects/{id}/results", Handler: plugin.Handle(guard(s.deck.ProjectResults))},
			{Method: "GET", Path: "/projects/{id}/sources", Handler: plugin.Handle(guard(s.projects.ProjectSources))},
			{Method: "POST", Path: "/projects/{id}/sources", Handler: plugin.HandleStatus(http.StatusCreated, guard(s.projects.AddSource))},
			{Method: "DELETE", Path: "/projects/{id}/sources/{source}", Handler: plugin.Handle(guard(s.projects.RemoveSource))},
			{Method: "GET", Path: "/chats", Handler: plugin.Handle(guard(s.projects.ListChats))},
			{Method: "PUT", Path: "/chats/{chat}", Handler: plugin.Handle(guard(s.projects.AttachChat))},
			{Method: "DELETE", Path: "/chats/{chat}", Handler: plugin.Handle(guard(s.projects.DetachChat))},
			{Method: "GET", Path: "/inbox", Handler: plugin.Handle(guard(s.proposals.Inbox))},
			{Method: "POST", Path: "/inbox/clear", Handler: plugin.Handle(guard(s.proposals.ClearInbox))},
			{Method: "POST", Path: "/inbox/suggest", Handler: plugin.Handle(guard(s.proposals.Suggest))},
			{Method: "PUT", Path: "/inbox/{id}/decision", Handler: plugin.Handle(guard(s.proposals.DecideProposal))},
			{Method: "DELETE", Path: "/inbox/{id}/decision", Handler: plugin.Handle(guard(s.proposals.UndoProposal))},
			{Method: "PUT", Path: "/settings", Handler: plugin.Handle(guard(s.Configure))},
			{Method: "GET", Path: "/cards", Handler: plugin.Handle(guard(s.deck.Cards))},
			{Method: "POST", Path: "/pause", Handler: plugin.Handle(guard(s.Pause))},
			{Method: "POST", Path: "/resume", Handler: plugin.Handle(guard(s.Resume))},
			{Method: "GET", Path: "/accounts/{id}/state", Handler: plugin.Handle(s.OwnerState)},
			{Method: "POST", Path: "/accounts/{id}/pause", Handler: plugin.Handle(s.PauseOwner)},
			{Method: "POST", Path: "/accounts/{id}/resume", Handler: plugin.Handle(s.ResumeOwner)},
			{Method: "PUT", Path: "/cards/{id}/verdict", Handler: plugin.Handle(guard(s.review.Verdict))},
			{Method: "DELETE", Path: "/cards/{id}/verdict", Handler: plugin.Handle(guard(s.review.Undo))},
			{Method: "POST", Path: "/cards/{id}/more", Handler: plugin.Handle(guard(s.review.More))},
			{Method: "POST", Path: "/cards/{id}/variations", Handler: plugin.HandleStatus(http.StatusAccepted, guard(s.review.Variations))},
			{Method: "DELETE", Path: "/discarded", Handler: plugin.Handle(guard(s.review.DeleteDiscards))},
			{Method: "POST", Path: "/failed/withdraw", Handler: plugin.Handle(guard(s.deck.WithdrawFailed))},
			{Method: "POST", Path: "/discarded/{id}/accept", Handler: plugin.Handle(guard(s.review.AcceptDiscard))},
		},
	}, nil
}

// guard refuses a call, which a tool makes as its route does, to an account without Dream. It names
// the record a call says is missing.
func guard[In, Out any](call plugin.Call[In, Out]) plugin.Call[In, Out] {
	return func(ctx context.Context, a accounts.Account, in In) (Out, error) {
		if !a.Access.Features["dream"] {
			var none Out
			return none, accounts.FeatureError("dream")
		}
		out, err := call(ctx, a, in)
		return out, plugin.Missing(err, core.NotFound)
	}
}
