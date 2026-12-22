package dream

import (
	"cmp"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"sync"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var schema embed.FS

var errConflict = errors.New("The Dream card or settings changed")
var errNameTaken = errors.New("Another project already has that name")
var errQuota = errors.New("Dream daily quota reached")

type Plugin struct{}

func (Plugin) Description() string {
	return "Makes new images and videos while Radiance is idle, guided by Taste."
}

type settings struct {
	CloudImageModels []string `yaml:"cloud-image-models" options:"models:cloud:image" needs:"cloud" doc:"Cloud image models Dream may use." example:"[cloud-image-model]" app:"true"`
	CloudVideoModels []string `yaml:"cloud-video-models" options:"models:cloud:video" needs:"cloud" doc:"Cloud video models Dream may use." example:"[cloud-video-model]" app:"true"`
	ImageModels      []string `yaml:"image-models" options:"models:image" doc:"Radiance image models Dream may use. With none, Dream uses every image model with a Library record once a daily image limit is set. MiniMax H3 Image stays out until Radiance confirms it for Dream." example:"[image-model]" app:"true"`
	VideoModels      []string `yaml:"video-models" options:"models:video" doc:"Radiance video models Dream may use, best first; the first remasters kept videos. With none, Dream uses every video model with a Library record once a daily video limit is set. FastH3 8-Step stays out until Radiance confirms its file." example:"[video-model]" app:"true"`
	Images           string   `yaml:"images" options:"values:radiance,cloud" needs:"cloud" doc:"Where Dream makes its images: on Radiance or in the cloud." default:"radiance" app:"true"`
	Videos           string   `yaml:"videos" options:"values:radiance,cloud" needs:"cloud" doc:"Where Dream makes its videos: on Radiance or in the cloud." default:"radiance" app:"true"`
	ImageLimit       int      `yaml:"image-daily-limit" min:"0" max:"10000" doc:"Dream's daily images for each account; 0 makes none." example:"12" app:"true"`
	VideoLimit       int      `yaml:"video-daily-limit" min:"0" max:"10000" doc:"Dream's daily videos for each account; 0 makes none." example:"4" app:"true"`
	// Override forces Dream on or off for every account; empty leaves each account's choice.
	Override    string `yaml:"override" options:"values:on,off" doc:"on or off turns Dream on or off for every account; unset leaves each account's choice." example:"off" app:"true"`
	UnseenLimit int    `yaml:"unseen-limit" min:"0" max:"2000" doc:"The most unseen images, and the most unseen videos, anyone can pause Dream at; 0 never pauses." default:"1000" app:"true"`
	IdleMinutes int    `yaml:"idle-minutes" min:"0" max:"120" doc:"Minutes the queue is idle before Dream makes anything or changes the Radiance image model loaded for other work." default:"5" app:"true"`
	WriterModel string `yaml:"writer-model" options:"models:cloud:chat" needs:"cloud" doc:"The cloud chat model that writes Dream's prompts; an uncensored one only for accounts with uncensored models. Unset, unavailable or failing, the assistant model writes them." default:"cloud/deepseek-flash-uncensored" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

type service struct {
	plugin.Services
	settings
	scheduler
	proposals *scheduler
	reviews   *scheduler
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
	// picks is whether Compare runs, whose picked winners Dream learns from.
	picks bool
	// phases are the accounts' runs of cards Dream writes before making them (writesRun).
	phasesMu sync.Mutex
	phases   map[int64]writePhase
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
	if err := config.Decode(values, &cfg); err != nil {
		return plugin.Contribution{}, err
	}
	if !deps.Enabled("taste") {
		return plugin.Contribution{}, errors.New("Dream requires the Taste plugin")
	}
	if len(cfg.CloudImageModels)+len(cfg.CloudVideoModels) != 0 && !deps.Enabled("cloud") {
		return plugin.Contribution{}, errors.New("cloud Dream models require the Cloud plugin")
	}
	if len(cfg.ImageModels)+len(cfg.VideoModels)+len(cfg.CloudImageModels)+len(cfg.CloudVideoModels) == 0 && cfg.ImageLimit+cfg.VideoLimit <= 0 {
		return plugin.Contribution{}, errors.New("image-daily-limit, video-daily-limit or a list of Dream models is required")
	}
	for _, where := range []string{cfg.Images, cfg.Videos} {
		if where != string(store.ProviderRadiance) && where != string(store.ProviderCloud) {
			return plugin.Contribution{}, errors.New("images and videos must be radiance or cloud")
		}
	}
	if cfg.Override != "" && cfg.Override != "on" && cfg.Override != "off" {
		return plugin.Contribution{}, errors.New("override must be on or off")
	}
	proposals, reviews := newScheduler(), newScheduler()
	s := &service{Services: deps, settings: cfg, scheduler: newScheduler(), proposals: &proposals, reviews: &reviews, picks: deps.Enabled("compare")}
	migrations, _ := fs.Sub(schema, "migrations")
	tasks := []func(context.Context){s.worker}
	if deps.Switches.DreamProposals {
		tasks = append(tasks, func(ctx context.Context) { s.proposals.run(ctx, s.proposalStartup, s.proposalStep) })
	}
	if deps.Models.Vision != "" && deps.Switches.DreamReviews {
		tasks = append(tasks, func(ctx context.Context) { s.reviews.run(ctx, s.reviewStartup, s.reviewStep) })
	}
	return plugin.Contribution{
		Tools:      s.tools(),
		Migrations: migrations, Events: []string{"state", "card", "quota", "project", "proposal"}, Tasks: tasks,
		Observe: map[string]func(int64, any){"chat.conversation.deleted": s.chatDeleted, "job.done": s.jobFinished, "job.failed": s.jobFinished, "job.cancelled": s.jobFinished,
			"media.marked": s.observeMark, "media.embedded": func(account int64, _ any) { s.signal(account) }, "settings.work": func(account int64, _ any) { s.signal(account) }},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/state", Handler: s.access(s.state)},
			{Method: "GET", Path: "/count", Handler: s.access(s.cardCounts)},
			{Method: "GET", Path: "/like-rates", Handler: s.access(s.likeRates)},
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
	raw, err := s.Radiance.LoRAs(ctx, model)
	var list struct{ Data []struct{ ID string } }
	if err != nil || json.Unmarshal(raw, &list) != nil {
		return
	}
	for _, entry := range list.Data {
		if _, known := s.Radiance.LoRAFits(ctx, model, entry.ID); !known {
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

// runs reports whether Dream makes the kind on the provider: with a configured model, or on
// Radiance with the kind's daily limit set, when Radiance's own models stand in.
func (s *service) runs(kind string, provider store.Provider) bool {
	limit := s.ImageLimit
	if kind == "video" {
		limit = s.VideoLimit
	}
	return len(s.models(kind, provider)) > 0 || provider == store.ProviderRadiance && limit > 0
}

func (s *service) models(kind string, provider store.Provider) []string {
	if provider == store.ProviderCloud {
		switch kind {
		case "image":
			return s.CloudImageModels
		case "video":
			return s.CloudVideoModels
		}
		return nil
	}
	switch kind {
	case "image":
		return s.ImageModels
	case "video":
		return s.VideoModels
	}
	return nil
}
