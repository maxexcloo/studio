package dream

import (
	"cmp"
	"context"
	"database/sql"
	"embed"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var schema embed.FS

var errConflict = errors.New("The Dream card or settings changed")
var errNameTaken = errors.New("Another project already has that name")
var errQuota = errors.New("Dream daily limit reached")

type Plugin struct{}

func (Plugin) Description() string {
	return "Makes new images and videos while Radiance is idle, guided by Taste."
}

func (Plugin) Needs() []string { return []string{"taste"} }

type settings struct {
	DreamModels []string `yaml:"models" options:"models:image+video+cloud" unset:"Every Local Model in Library" doc:"The image and video models Dream may use, local and cloud." example:"[image-model, video-model]" app:"true"`
	StopsCloud  int      `yaml:"stops-cloud-at" min:"0" max:"100" needs:"cloud" doc:"The share of the cloud provider's quota used, in percent, at which Dream turns to local models only." default:"50" app:"true"`
	ImageLimit  int      `yaml:"daily-limit-images" min:"0" max:"10000" doc:"Dream's daily images for each account; 0 makes none." example:"12" app:"true" required:"true"`
	VideoLimit  int      `yaml:"daily-limit-videos" min:"0" max:"10000" doc:"Dream's daily videos for each account; 0 makes none." example:"4" app:"true" required:"true"`
	// Override forces Dream on or off for every account; empty leaves each account's choice.
	Override        string `yaml:"override" options:"values:on,off" doc:"Turns Dream on or off for every account; unset leaves each account's choice." example:"off" app:"true"`
	UnseenLimit     int    `yaml:"unseen-limit" min:"0" max:"2000" doc:"The highest unseen count anyone can pause Dream at; 0 never pauses." default:"1000" app:"true"`
	IdleMinutes     int    `yaml:"idle-minutes" min:"0" max:"120" doc:"Idle minutes before Dream starts or changes the loaded model." default:"5" app:"true"`
	QualitySteering bool   `yaml:"quality-steering" doc:"Draws a model less often once Dream's own checks of its images keep marking them poorly; Administration's Quality shows the marks either way." default:"false" app:"true"`
	WriterModel     string `yaml:"writer-model" options:"models:cloud:chat" needs:"cloud" unset:"assistant.away-model,assistant.model,Any Ready Text Model" doc:"The cloud text model that writes Dream's prompts." example:"cloud/text-model" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

type service struct {
	plugin.Services
	settings
	scheduler
	proposals *scheduler
	reviews   *scheduler
	quality   *scheduler
	// batching holds the accounts whose proposal batch is running, so Suggest Now and the worker
	// never run one at once.
	batching sync.Map
	// judging holds the models whose LoRAs judgeLoRAs is asking Radiance about.
	judging sync.Map
	// unjudged holds, by model, a LoRA stack a comparison wanted that Radiance hasn't confirmed, for
	// judgeLoRAs to ask about once the model is open.
	unjudged sync.Map
	// screened holds the ready comparisons screen has measured, so each is measured once.
	screened screenedCards
	// picks reads the winners picked in Compare, which Dream learns from; nil while Compare is off.
	picks picker
	// phases are the accounts' runs of cards Dream writes before making them (writesRun).
	phasesMu sync.Mutex
	phases   map[int64]writePhase
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if len(cfg.DreamModels) == 0 && cfg.ImageLimit+cfg.VideoLimit <= 0 {
		return plugin.Contribution{}, errors.New("daily-limit-images, daily-limit-videos or a list of Dream models is required")
	}
	if cfg.Override != "" && cfg.Override != "on" && cfg.Override != "off" {
		return plugin.Contribution{}, errors.New("override must be on or off")
	}
	proposals, reviews, quality := newScheduler(), newScheduler(), newScheduler()
	s := &service{Services: deps, settings: cfg, scheduler: newScheduler(), proposals: &proposals, reviews: &reviews, quality: &quality}
	if deps.Enabled("compare") {
		s.picks = func(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]plugin.Pick, error) {
			return deps.Compare.Picks(ctx, tx, account, limit)
		}
	}
	migrations, _ := fs.Sub(schema, "migrations")
	tasks := []func(context.Context){s.worker}
	if deps.Switches.DreamProposals {
		tasks = append(tasks, func(ctx context.Context) { s.proposals.run(ctx, s.proposalStartup, s.proposalStep) })
	}
	if deps.Models.Vision != "" && deps.Switches.DreamReviews {
		tasks = append(tasks, func(ctx context.Context) { s.reviews.run(ctx, s.reviewStartup, s.reviewStep) },
			func(ctx context.Context) { s.quality.run(ctx, s.qualityStartup, s.qualityStep) })
	}
	return plugin.Contribution{
		Dream: &plugin.Dream{Brief: s.brief, Origin: s.origin},
		Tools: s.tools(),
		Init: func(context.Context) error {
			deps.Queue.SetQuiet(cfg.idle())
			return nil
		},
		Migrations: migrations, Events: []string{"state", "card", "quota", "project", "proposal"}, Tasks: tasks,
		Observe: map[string]func(int64, any){"chat.conversation.deleted": s.chatDeleted, "job.done": s.jobFinished, "job.failed": s.jobFinished, "job.cancelled": s.jobFinished,
			"media.marked": s.observeMark, "media.embedded": func(account int64, _ any) { s.signal(account) }, "settings.work": func(account int64, _ any) { s.signal(account) }},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/state", Handler: s.access(s.state)},
			{Method: "GET", Path: "/count", Handler: s.access(s.cardCounts)},
			{Method: "GET", Path: "/like-rates", Handler: s.access(s.likeRates)},
			{Method: "GET", Path: "/quality", Handler: s.qualityOf},
			{Method: "POST", Path: "/visit", Handler: s.access(s.visit)},
			{Method: "PUT", Path: "/allocation", Handler: s.access(s.setAllocation)},
			{Method: "POST", Path: "/reset-limit", Handler: s.access(s.resetLimit)},
			{Method: "PUT", Path: "/cards/{id}/notes", Handler: s.access(s.notes)},
			{Method: "GET", Path: "/projects", Handler: s.access(s.projects)},
			{Method: "POST", Path: "/projects", Handler: s.access(s.createProject)},
			{Method: "GET", Path: "/projects/{id}", Handler: s.access(s.project)},
			{Method: "PUT", Path: "/projects/{id}", Handler: s.access(s.editProject)},
			{Method: "GET", Path: "/projects/{id}/changes", Handler: s.access(s.projectChanges)},
			{Method: "DELETE", Path: "/projects/{id}", Handler: s.access(s.archiveProject)},
			{Method: "POST", Path: "/projects/{id}/undo", Handler: s.access(s.undoProject)},
			{Method: "GET", Path: "/projects/{id}/results", Handler: s.access(s.projectResults)},
			{Method: "GET", Path: "/projects/{id}/sources", Handler: s.access(s.projectSources)},
			{Method: "POST", Path: "/projects/{id}/sources", Handler: s.access(s.addSource)},
			{Method: "DELETE", Path: "/projects/{id}/sources/{source}", Handler: s.access(s.removeSource)},
			{Method: "GET", Path: "/chats", Handler: s.access(s.chats)},
			{Method: "PUT", Path: "/chats/{chat}", Handler: s.access(s.attachChat)},
			{Method: "DELETE", Path: "/chats/{chat}", Handler: s.access(s.detachChat)},
			{Method: "GET", Path: "/inbox", Handler: s.access(s.inbox)},
			{Method: "POST", Path: "/inbox/clear", Handler: s.access(s.clearInbox)},
			{Method: "POST", Path: "/inbox/suggest", Handler: s.access(s.suggest)},
			{Method: "PUT", Path: "/inbox/{id}/decision", Handler: s.access(s.decideProposal)},
			{Method: "DELETE", Path: "/inbox/{id}/decision", Handler: s.access(s.undoProposal)},
			{Method: "PUT", Path: "/settings", Handler: s.access(s.configure)},
			{Method: "GET", Path: "/cards", Handler: s.access(s.cards)},
			{Method: "GET", Path: "/past", Handler: s.access(s.past)},
			{Method: "POST", Path: "/pause", Handler: s.access(s.pause)},
			{Method: "POST", Path: "/resume", Handler: s.access(s.pause)},
			{Method: "GET", Path: "/accounts/{id}/state", Handler: s.ownerState},
			{Method: "POST", Path: "/accounts/{id}/pause", Handler: s.ownerState},
			{Method: "POST", Path: "/accounts/{id}/resume", Handler: s.ownerState},
			{Method: "PUT", Path: "/cards/{id}/verdict", Handler: s.access(s.verdict)},
			{Method: "DELETE", Path: "/cards/{id}/verdict", Handler: s.access(s.undo)},
			{Method: "POST", Path: "/cards/{id}/more", Handler: s.access(s.more)},
			{Method: "POST", Path: "/cards/{id}/variations", Handler: s.access(s.variations)},
			{Method: "DELETE", Path: "/discarded", Handler: s.access(s.deleteDiscards)},
			{Method: "POST", Path: "/failed/withdraw", Handler: s.access(s.withdrawFailed)},
			{Method: "POST", Path: "/discarded/{id}/accept", Handler: s.access(s.acceptDiscard)},
		},
	}, nil
}

func (s *service) access(handler func(http.ResponseWriter, *http.Request, store.Account)) func(http.ResponseWriter, *http.Request, store.Account) {
	return func(w http.ResponseWriter, r *http.Request, a store.Account) {
		if !a.Access.Features["dream"] {
			replyError(w, store.FeatureError("dream"))
			return
		}
		handler(w, r, a)
	}
}

func replyError(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, errConflict), errors.Is(err, errNameTaken):
		plugin.Problem(w, 409, err.Error())
	case errors.Is(err, safety.ErrRefused):
		plugin.Problem(w, 422, err.Error())
	case errors.Is(err, errQuota):
		plugin.Problem(w, 429, err.Error())
	default:
		return plugin.Respond(w, err, "Dream card or account not found")
	}
	return false
}

// jobFinished wakes Dream when a job ends: Dream's own for that account, or any non-Dream job,
// which other accounts waiting on the idle delay or Radiance may be waiting on.
func (s *service) jobFinished(account int64, value any) {
	if job, ok := value.(store.Job); ok {
		if job.Staged && job.Status == "done" {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil {
				go s.discardWithdrawn(ctx, account)
			}
		}
		// A job Radiance just finished has left its model open.
		if job.Status == "done" && cmp.Or(job.Provider, store.ProviderRadiance) == store.ProviderRadiance {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil && s.Radiance != nil {
				go s.judgeLoRAs(ctx, job.Model)
			}
		}
		s.signal(account)
		if job.Origin != "dream" {
			s.signalWaiting()
		}
	}
}

// judgeLoRAs asks Radiance which of a model's LoRAs it applies. Radiance says so only of an open
// model, and Dream mostly writes while its models are closed, so it asks here and the kept answers
// serve loraCatalogue and the comparisons' planner later. A LoRA it can't judge now ends the pass.
func (s *service) judgeLoRAs(ctx context.Context, model string) {
	if _, busy := s.judging.LoadOrStore(model, struct{}{}); busy {
		return
	}
	defer s.judging.Delete(model)
	listed, err := s.Radiance.LoRANames(ctx, model)
	if err != nil {
		return
	}
	for _, name := range listed {
		if _, known := s.Radiance.LoRAFits(ctx, model, name); !known {
			return
		}
	}
	// A stack is asked about as makeJobs fits it: each LoRA beside those before it.
	if stack, wanted := s.unjudged.LoadAndDelete(model); wanted {
		names := stack.([]string)
		for i := range names {
			if _, known := s.Radiance.LoRAFits(ctx, model, names[:i+1]...); !known {
				return
			}
		}
	}
}

// runs reports whether Dream makes the kind on the provider: in the cloud with a chosen cloud model
// of the kind; on Radiance with the kind's daily limit set and a local model chosen, or none chosen
// at all, when Radiance's own models stand in.
func (s *service) runs(kind string, provider store.Provider) bool {
	if provider == store.ProviderCloud {
		return len(s.models(kind, provider)) > 0
	}
	limit := s.ImageLimit
	if kind == "video" {
		limit = s.VideoLimit
	}
	return limit > 0 && (len(s.DreamModels) == 0 || len(s.models(kind, provider)) > 0)
}

// models are the kind's models Dream may use on the provider, from the one list that holds the
// local and cloud models of both kinds: the cloud's of the kind, or every local one, which
// Radiance's catalogue tells apart when Dream picks from it. Unset, Dream uses every local model and
// none in the cloud.
func (s *service) models(kind string, provider store.Provider) []string {
	var out []string
	for _, id := range s.DreamModels {
		cloud := strings.HasPrefix(id, radiance.CloudFamily+"-")
		if cloud == (provider == store.ProviderCloud) && (!cloud || strings.HasPrefix(id, radiance.CloudFamily+"-"+kind)) {
			out = append(out, id)
		}
	}
	return out
}
