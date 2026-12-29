package dream

import (
	"cmp"
	"context"
	"database/sql"
	"embed"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"slices"
	"sync"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var schema embed.FS

const notFound = "Dream card or account not found"

var errConflict error = plugin.ConflictError("The Dream card or settings changed")
var errNameTaken error = plugin.ConflictError("Another project already has that name")
var errQuota = errors.New("Dream daily limit reached")

type Plugin struct{}

func (Plugin) Description() string {
	return "Makes new work while Radiance is idle."
}

func (Plugin) On() bool { return true }

func (Plugin) Needs() []string { return []string{"taste"} }

type settings struct {
	StopsCloud int    `yaml:"stops-cloud-at" min:"0" max:"100" needs:"cloud" doc:"Quota percent; then local only." default:"50" app:"true"`
	ImageLimit int    `yaml:"daily-limit-images" min:"0" max:"10000" doc:"Per account; 0 makes none." default:"200" app:"true"`
	VideoLimit int    `yaml:"daily-limit-videos" min:"0" max:"10000" doc:"Per account; 0 makes none." default:"100" app:"true"`
	Window     string `yaml:"window" options:"hours" doc:"When Dream may run." default:"00:00-00:00" app:"true"`
	// Override forces Dream on or off for every account; empty leaves each account's choice.
	Override        string `yaml:"override" options:"values:on,off" doc:"On or off for everyone; unset, each chooses." example:"off" app:"true"`
	UnseenLimit     int    `yaml:"unseen-limit" min:"0" max:"2000" doc:"Highest anyone can choose; 0 never." default:"1000" app:"true"`
	IdleMinutes     int    `yaml:"idle-minutes" min:"0" max:"120" doc:"Idle time before Dream starts." default:"10" app:"true"`
	QualitySteering bool   `yaml:"quality-steering" doc:"Uses Dream's checks to draw poor models less." default:"true" app:"true"`
}

func (Plugin) Settings() any { return &settings{} }

type service struct {
	plugin.Services
	settings
	// hours are when Dream may start work (settings.Window).
	hours radiance.Window
	scheduler
	proposals *scheduler
	quality   *scheduler
	// batching holds the accounts whose proposal batch is running, so Suggest Now and the worker
	// never run one at once.
	batching sync.Map
	// judging holds the models whose LoRAs judgeLoRAs is asking Radiance about.
	judging sync.Map
	// unjudged holds, by model, a LoRA stack a comparison wanted that Radiance hasn't confirmed, for
	// judgeLoRAs to ask about once the model is open.
	unjudged sync.Map
	// characterRests holds, by account, when Dream next tries to write a character after failing to.
	characterRests sync.Map
	// unwritten holds, by account, until when its love cards let others go ahead, as the writer couldn't
	// write their takes.
	unwritten sync.Map
	// library reads Library's model records; nil reads the store's.
	library func(context.Context) ([]store.DreamModel, error)
	// picks reads the winners picked in Compare, which Dream learns from; nil while Compare is off.
	picks picker
	// phases are the accounts' runs of cards Dream writes before making them (writesRun).
	phasesMu sync.Mutex
	phases   map[int64]writePhase
	wgMu     sync.Mutex
	stopping bool
	wg       sync.WaitGroup
}

func (s *service) goTask(fn func()) {
	s.wgMu.Lock()
	defer s.wgMu.Unlock()
	if !s.stopping {
		s.wg.Go(fn)
	}
}

func (s *service) shutdown(ctx context.Context) {
	<-ctx.Done()
	s.wgMu.Lock()
	s.stopping = true
	s.wgMu.Unlock()
	s.wg.Wait()
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	var cfg settings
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
	proposals, quality := newScheduler(), newScheduler()
	s := &service{Services: deps, settings: cfg, hours: radiance.Window{From: from, To: to, Location: deps.Switches.Location}, scheduler: newScheduler(), proposals: &proposals, quality: &quality}
	if deps.Enabled("compare") {
		s.picks = func(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]plugin.Pick, error) {
			return deps.Compare.Picks(ctx, tx, account, limit)
		}
	}
	migrations, _ := fs.Sub(schema, "migrations")
	tasks := []func(context.Context){s.worker, s.shutdown}
	if deps.Switches.DreamProposals {
		tasks = append(tasks, func(ctx context.Context) { s.proposals.run(ctx, s.proposalStartup, s.proposalStep) })
	}
	if deps.Switches.DreamReviews {
		tasks = append(tasks, func(ctx context.Context) { s.quality.run(ctx, s.qualityStartup, s.qualityStep) })
	}
	offers := &plugin.Dream{Brief: s.brief, Origin: s.origin, Discarded: s.discarded}
	if deps.Switches.DreamReviews {
		offers.Unreviewed = s.unreviewed
	}
	return plugin.Contribution{
		Dream: offers,
		Tools: s.tools(),
		Init: func(context.Context) error {
			deps.Queue.SetQuiet(cfg.idle())
			deps.Queue.SetUpgradeHold(s.holdsUpgrades)
			deps.Queue.SetDreamResumed(s.resumed)
			return nil
		},
		Migrations: migrations, Tasks: tasks,
		Observe: map[string]func(int64, any){plugin.ChatDeleted.Name(): s.chatDeleted, store.JobDone.Name(): s.jobFinished, store.JobFailed.Name(): s.jobFinished, store.JobCancelled.Name(): s.jobFinished,
			store.MediaMarked.Name(): s.observeMark, store.MediaEmbedded.Name(): func(account int64, _ any) { s.signal(account) }, store.WorkSaved.Name(): func(account int64, _ any) {
				s.signal(account)
				s.quality.signal(account)
			}},
		Routes: []plugin.Route{
			{Method: "GET", Path: "/state", Handler: plugin.Handle(guard(s.state))},
			{Method: "GET", Path: "/count", Handler: plugin.Handle(guard(s.cardCounts))},
			{Method: "GET", Path: "/like-rates", Handler: plugin.Handle(guard(s.likeRates))},
			{Method: "GET", Path: "/morning", Handler: plugin.Handle(guard(s.morning))},
			{Method: "GET", Path: "/estimate", Handler: plugin.Handle(s.estimate)},
			{Method: "GET", Path: "/quality", Handler: plugin.Handle(s.qualityOf)},
			{Method: "POST", Path: "/visit", Handler: plugin.Handle(guard(s.visit))},
			{Method: "PUT", Path: "/allocation", Handler: plugin.Handle(guard(s.setAllocation))},
			{Method: "POST", Path: "/reset-limit", Handler: plugin.Handle(guard(s.resetLimit))},
			{Method: "GET", Path: "/projects", Handler: plugin.Handle(guard(s.projects))},
			{Method: "POST", Path: "/projects", Handler: plugin.HandleStatus(http.StatusCreated, guard(s.createProject))},
			{Method: "GET", Path: "/projects/{id}", Handler: plugin.Handle(guard(s.project))},
			{Method: "PUT", Path: "/projects/{id}", Handler: plugin.Handle(guard(s.editProject))},
			{Method: "GET", Path: "/projects/{id}/changes", Handler: plugin.Handle(guard(s.projectChanges))},
			{Method: "DELETE", Path: "/projects/{id}", Handler: plugin.Handle(guard(s.archiveProject))},
			{Method: "POST", Path: "/projects/{id}/undo", Handler: plugin.Handle(guard(s.undoProject))},
			{Method: "GET", Path: "/projects/{id}/results", Handler: plugin.Handle(guard(s.projectResults))},
			{Method: "GET", Path: "/projects/{id}/sources", Handler: plugin.Handle(guard(s.projectSources))},
			{Method: "POST", Path: "/projects/{id}/sources", Handler: plugin.HandleStatus(http.StatusCreated, guard(s.addSource))},
			{Method: "DELETE", Path: "/projects/{id}/sources/{source}", Handler: plugin.Handle(guard(s.removeSource))},
			{Method: "GET", Path: "/chats", Handler: plugin.Handle(guard(s.chats))},
			{Method: "PUT", Path: "/chats/{chat}", Handler: plugin.Handle(guard(s.attachChat))},
			{Method: "DELETE", Path: "/chats/{chat}", Handler: plugin.Handle(guard(s.detachChat))},
			{Method: "GET", Path: "/inbox", Handler: plugin.Handle(guard(s.inbox))},
			{Method: "POST", Path: "/inbox/clear", Handler: plugin.Handle(guard(s.clearInbox))},
			{Method: "POST", Path: "/inbox/suggest", Handler: plugin.Handle(guard(s.suggest))},
			{Method: "PUT", Path: "/inbox/{id}/decision", Handler: plugin.Handle(guard(s.decideProposal))},
			{Method: "DELETE", Path: "/inbox/{id}/decision", Handler: plugin.Handle(guard(s.undoProposal))},
			{Method: "PUT", Path: "/settings", Handler: plugin.Handle(guard(s.configure))},
			{Method: "GET", Path: "/cards", Handler: plugin.Handle(guard(s.cards))},
			{Method: "POST", Path: "/pause", Handler: plugin.Handle(guard(s.pause))},
			{Method: "POST", Path: "/resume", Handler: plugin.Handle(guard(s.resume))},
			{Method: "GET", Path: "/accounts/{id}/state", Handler: plugin.Handle(s.ownerState)},
			{Method: "POST", Path: "/accounts/{id}/pause", Handler: plugin.Handle(s.pauseOwner)},
			{Method: "POST", Path: "/accounts/{id}/resume", Handler: plugin.Handle(s.resumeOwner)},
			{Method: "PUT", Path: "/cards/{id}/verdict", Handler: plugin.Handle(guard(s.verdict))},
			{Method: "DELETE", Path: "/cards/{id}/verdict", Handler: plugin.Handle(guard(s.undo))},
			{Method: "POST", Path: "/cards/{id}/more", Handler: plugin.Handle(guard(s.more))},
			{Method: "POST", Path: "/cards/{id}/variations", Handler: plugin.HandleStatus(http.StatusAccepted, guard(s.variations))},
			{Method: "DELETE", Path: "/discarded", Handler: plugin.Handle(guard(s.deleteDiscards))},
			{Method: "POST", Path: "/failed/withdraw", Handler: plugin.Handle(guard(s.withdrawFailed))},
			{Method: "POST", Path: "/discarded/{id}/accept", Handler: plugin.Handle(guard(s.acceptDiscard))},
		},
	}, nil
}

// guard refuses a call, which a tool makes as its route does, to an account without Dream. It names
// the record a call says is missing.
func guard[In, Out any](call plugin.Call[In, Out]) plugin.Call[In, Out] {
	return func(ctx context.Context, a store.Account, in In) (Out, error) {
		if !a.Access.Features["dream"] {
			var none Out
			return none, store.FeatureError("dream")
		}
		out, err := call(ctx, a, in)
		return out, plugin.Missing(err, notFound)
	}
}

// named is a route's card, project, suggestion or discarded result.
type named struct {
	ID int64 `json:"-" path:"id" label:"card"`
}

// jobFinished wakes Dream when a job ends: Dream's own for that account, or any non-Dream job,
// which other accounts waiting on the idle delay or Radiance may be waiting on.
func (s *service) jobFinished(account int64, value any) {
	if job, ok := value.(store.Job); ok {
		if job.Staged && job.Status == "done" {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil {
				s.goTask(func() { s.discardWithdrawn(ctx, account) })
			}
		}
		// A job Radiance just finished has left its model open.
		if job.Status == "done" && cmp.Or(job.Provider, store.ProviderRadiance) == store.ProviderRadiance {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil && s.Radiance != nil {
				s.goTask(func() { s.judgeLoRAs(ctx, job.Model) })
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

// vision is the model Dream's checks read images with now, Administration › Models' Vision, or empty
// while none is chosen, when the checks wait.
func (s *service) vision() string { return s.StudioModels().Vision }

// runs reports whether Dream makes the kind on the provider: in the cloud with a cloud model of the
// kind Library has it use; on Radiance with the kind's daily limit set, unless Library keeps every
// local model of the kind out of Dream.
func (s *service) runs(ctx context.Context, kind string, provider store.Provider) bool {
	models := s.models(ctx, kind, provider)
	if provider == store.ProviderCloud {
		return len(models) > 0
	}
	limit := s.ImageLimit
	if kind == "video" {
		limit = s.VideoLimit
	}
	return limit > 0 && (len(models) > 0 || !slices.ContainsFunc(s.recorded(ctx), func(m store.DreamModel) bool { return s.ofKind(m, kind, provider) }))
}

// cloudAllowed reports whether an account's cards may run in the cloud.
func (s *service) cloudAllowed(a store.Account) bool {
	return s.Enabled("cloud") && a.Access.Features["cloudModels"]
}

// models are the kind's models Library lets Dream use on the provider (Use in Dream): the cloud's that
// say so, and every local one that doesn't say otherwise, which Radiance must also offer (selectable).
func (s *service) models(ctx context.Context, kind string, provider store.Provider) []string {
	var out []string
	for _, m := range s.recorded(ctx) {
		if s.ofKind(m, kind, provider) && (m.On != nil && *m.On || m.On == nil && provider == store.ProviderRadiance) {
			out = append(out, m.ID)
		}
	}
	return out
}

// ofKind reports whether a record's model makes the kind on the provider. A local record that names
// no kind may make either.
func (s *service) ofKind(m store.DreamModel, kind string, provider store.Provider) bool {
	made := radiance.HostedKind(m.ID)
	if made == "" && s.Cloud != nil && s.Cloud.Kind != nil {
		made = s.Cloud.Kind(m.ID)
	}
	if made != "" {
		return provider == store.ProviderCloud && made == kind
	}
	return provider == store.ProviderRadiance && (m.Kind == kind || m.Kind == "")
}

// recorded is Library's model records, none while they can't be read.
func (s *service) recorded(ctx context.Context) []store.DreamModel {
	read := s.library
	if read == nil {
		read = s.Store.DreamModels
	}
	models, err := read(ctx)
	if err != nil {
		slog.Warn("Dream could not read which models it may use", "error", err)
	}
	return models
}
