package dream

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// personal holds an account's own Dream choices.
type personal plugin.DreamSettings

var (
	targetLengths   = []int{autoLength, 0, 20, 30}
	longClipChoices = []string{"off", "sometimes", "often"}
	upscaleChoices  = []string{"off", "auto", "2x", "4x"}
	explorations    = []string{"familiar", "balanced", "exploratory"}
)

const mixBudget = 100

// autoLength is Target Length's Auto: one continuation of each kept clip.
const autoLength = -1

func defaults() personal {
	return personal{
		PauseAfterUnseenImages: 500, PauseAfterUnseenVideos: 250, MixNew: 40, MixComparisons: 30, MixExisting: 30,
		Characters: true, TargetLength: autoLength, LongClips: "sometimes", UpscaleKept: "off", Exploration: "balanced", LearnCivitai: true, LearnReddit: true,
	}
}

// unseen is the number of waiting cards of kind Dream stops at; 0 never stops.
func (p personal) unseen(rules settings, kind string) int {
	if kind == "video" {
		return min(p.PauseAfterUnseenVideos, rules.UnseenLimit)
	}
	return min(p.PauseAfterUnseenImages, rules.UnseenLimit)
}

// comparisonUnseen is the number of waiting comparisons at which Dream stops planning more. They
// wait apart from the feed, so they count apart from the feed's unseen limit. Video comparisons
// cost far more GPU time, so their own waiting lane caps earlier.
const (
	comparisonUnseen      = 20
	videoComparisonUnseen = 4
)

// validUnseen allows from 1 to the administrator's limit, and 0 (never wait) for an administrator or
// when the limit is 0.
func validUnseen(n int, rules settings, role string) bool {
	if n == 0 {
		return rules.UnseenLimit == 0 || role == store.Administrator
	}
	return n > 0 && n <= rules.UnseenLimit
}

// validSettings checks the settings a patch leaves.
func validSettings(p personal, patch map[string]json.RawMessage) string {
	mix := []int{p.MixNew, p.MixComparisons, p.MixExisting}
	_, n := patch["mixNew"]
	_, c := patch["mixComparisons"]
	_, e := patch["mixExisting"]
	if (n || c || e) && (slices.Min(mix) < 0 || mix[0]+mix[1]+mix[2] != mixBudget) {
		return "Set the Dream mix to whole numbers totalling 100"
	}
	if !slices.Contains(targetLengths, p.TargetLength) || !slices.Contains(longClipChoices, p.LongClips) || !slices.Contains(upscaleChoices, p.UpscaleKept) || !slices.Contains(explorations, p.Exploration) {
		return "Choose one of the offered Dream settings"
	}
	return ""
}

// accountState holds the account's saved settings and, read with the policy, the settings Dream
// follows: the administrator's override and unseen limit apply when read and are never saved.
type accountState struct {
	// Paused is whether Dream is stopped for the account: by its pause, or by the administrator's
	// override turning Dream off for everyone.
	Paused bool `json:"paused"`
	// Held is an administrator's pause of Dream for every account, which leaves Paused as it is.
	Held   bool   `json:"held"`
	Status string `json:"status"`
	Error  string `json:"error"`
	// ResumesAt is when a waiting Dream resumes, in Unix milliseconds, or 0 when unknown.
	ResumesAt int64    `json:"resumesAt"`
	Settings  personal `json:"settings"`
	// Defaults are the settings an account that never chose has, for Settings' Use Default.
	Defaults  personal `json:"defaults"`
	Effective personal `json:"effective"`
	Version   int64    `json:"-"`
	work      store.WorkDefaults
	// own is the account's saved pause; off is whether the override turns Dream off.
	own, off bool
	// cloud is whether cloud generation is available to the account.
	cloud bool
	// limits are the account's own daily limits.
	limits allocation
}

// stopped reports whether Dream starts nothing for the account: paused for it or for everyone.
func (a accountState) stopped() bool { return a.Paused || a.Held }

// makes reports whether the account has Dream make kind: a daily limit of 0 turns it off.
func (a accountState) makes(rules settings, kind string) bool {
	return a.limits.of(rules, kind) > 0
}

// home is where Dream makes kind for this account unless the cloud takes a turn: on Radiance with
// local models, else in the cloud where the account may use it.
func (s *service) home(ctx context.Context, a accountState, kind string) store.Provider {
	if !s.runs(ctx, kind, store.ProviderRadiance) && a.cloud && s.runs(ctx, kind, store.ProviderCloud) {
		return store.ProviderCloud
	}
	return store.ProviderRadiance
}

func (s *service) readState(ctx context.Context, tx *sql.Tx, account store.Account) (accountState, error) {
	a := accountState{Paused: true, Status: paused, cloud: s.cloudAllowed(account)}
	var saved []byte
	err := tx.QueryRowContext(ctx, `SELECT paused,status,error,resumes_at,version,settings FROM dream_accounts WHERE account_id=?`, account.ID).
		Scan(&a.Paused, &a.Status, &a.Error, &a.ResumesAt, &a.Version, &saved)
	fresh := errors.Is(err, sql.ErrNoRows)
	if err != nil && !fresh {
		return a, err
	}
	if err := tx.QueryRowContext(ctx, "SELECT "+store.DreamHeldSQL).Scan(&a.Held); err != nil {
		return a, err
	}
	// Settings › Models are read outside tx, so only once its snapshot has started; they are then
	// never older than the Dream settings read with them.
	if a.work, _, err = s.Store.Work(ctx); err != nil {
		return a, err
	}
	if a.limits, err = readAllocation(ctx, tx, account.ID); err != nil {
		return a, err
	}
	a.Defaults = defaults()
	a.Settings = a.Defaults
	if saved != nil {
		if err := json.Unmarshal(saved, &a.Settings); err != nil {
			return a, err
		}
	}
	rules := s.settings
	// Never pausing passes the administrator's unseen limit, so only an administrator keeps it.
	if account.Role != store.Administrator {
		a.Settings.PauseAfterUnseenImages = cmp.Or(a.Settings.PauseAfterUnseenImages, rules.UnseenLimit)
		a.Settings.PauseAfterUnseenVideos = cmp.Or(a.Settings.PauseAfterUnseenVideos, rules.UnseenLimit)
	}
	// An account's new Dream starts paused, unless the override turns Dream on by default.
	a.own = a.Paused && !(fresh && rules.Override == "on")
	a.follow(rules)
	return a, nil
}

// follow applies the policy to the account's own pause and settings.
func (a *accountState) follow(rules settings) {
	a.Effective = a.Settings.within(rules)
	a.off = rules.Override == "off"
	a.Paused = a.off || a.own
}

// within is the settings as the policy lets Dream follow them.
func (p personal) within(rules settings) personal {
	p.PauseAfterUnseenImages, p.PauseAfterUnseenVideos = p.unseen(rules, "image"), p.unseen(rules, "video")
	return p
}

// limits are the administrator's limits a person's settings keep within.
type limits struct {
	ImageLimit  int `json:"imageLimit"`
	VideoLimit  int `json:"videoLimit"`
	UnseenLimit int `json:"unseenLimit"`
}

// stateView is Dream's status as its screens and tools show it.
type stateView struct {
	accountState
	Locked     []string         `json:"locked"`
	Limits     limits           `json:"limits"`
	Ready      int              `json:"ready"`
	Pending    int              `json:"pending"`
	Counts     deckCounts       `json:"counts"`
	Allocation allocation       `json:"allocation"`
	LastVisit  *int64           `json:"lastVisit"`
	Image      quota            `json:"image"`
	Video      quota            `json:"video"`
	ResetsAt   time.Time        `json:"resetsAt"`
	Today      map[string]split `json:"today"`
	Cloud      *cloudStatus     `json:"cloud"`
}

func (s *service) state(ctx context.Context, a store.Account, _ plugin.None) (stateView, error) {
	rules := s.settings
	now := time.Now()
	start, tomorrow := localDay(now)
	out := stateView{Locked: []string{}, Limits: limits{rules.ImageLimit, rules.VideoLimit, rules.UnseenLimit}, ResetsAt: tomorrow}
	var cloudToday int
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if out.accountState, err = s.readState(ctx, tx, a); err != nil {
			return err
		}
		if out.Image, err = s.allowance(ctx, tx, a.ID, out.Effective, "image", now); err != nil {
			return err
		}
		if out.Video, err = s.allowance(ctx, tx, a.ID, out.Effective, "video", now); err != nil {
			return err
		}
		if out.Counts, err = s.deck(ctx, tx, a.ID); err != nil {
			return err
		}
		out.Allocation = out.limits
		if out.Today, err = madeToday(ctx, tx, a.ID, now); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+todaysJobs+` AND j.provider='cloud'`, a.ID, nil, start.UnixMilli(), tomorrow.UnixMilli()).
			Scan(&cloudToday); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT (SELECT since FROM dream_visits WHERE account_id=?)", a.ID).Scan(&out.LastVisit)
	})
	if err != nil {
		return stateView{}, err
	}
	if rules.Override == "off" {
		out.Locked = append(out.Locked, "paused")
	} else if out.Held {
		// Only shown so: the saved status stands again once an administrator resumes Dream.
		out.Status, out.Error, out.ResumesAt = paused, "Paused by an Administrator", 0
	}
	// A kind without a model for Dream offers no limit.
	if !s.runs(ctx, "image", s.home(ctx, out.accountState, "image")) {
		out.Limits.ImageLimit, out.Image = 0, quota{}
	}
	if !s.runs(ctx, "video", s.home(ctx, out.accountState, "video")) {
		out.Limits.VideoLimit, out.Video = 0, quota{}
	}
	out.Ready, out.Pending = out.Counts.Image.Ready+out.Counts.Video.Ready, out.Counts.Image.Pending+out.Counts.Video.Pending
	out.Cloud = s.cloudStatusOf(ctx, out.accountState, cloudToday)
	return out, nil
}

// cloudStatus is what Dream made in the cloud today and, while it keeps to local models, when the
// provider's quota resets, where known.
type cloudStatus struct {
	Today    int        `json:"today"`
	Held     bool       `json:"held"`
	ResetsAt *time.Time `json:"resetsAt,omitempty"`
}

// cloudStatusOf is Dream's cloud status, or nil where the account has no cloud model to use.
func (s *service) cloudStatusOf(ctx context.Context, state accountState, today int) *cloudStatus {
	if !state.cloud || len(s.models(ctx, "image", store.ProviderCloud))+len(s.models(ctx, "video", store.ProviderCloud)) == 0 {
		return nil
	}
	held, resets := s.cloudHeld(ctx, state)
	status := &cloudStatus{Today: today, Held: held}
	if held && !resets.IsZero() {
		status.ResetsAt = &resets
	}
	return status
}

// split is how much of each mix group Dream made.
type split struct {
	New        int `json:"new"`
	Comparison int `json:"comparison"`
	Existing   int `json:"existing"`
}

// madeToday is the mix of today's use of the daily limit, by kind: the jobs allowance counts as
// used, by their card's group.
func madeToday(ctx context.Context, tx *sql.Tx, account int64, now time.Time) (map[string]split, error) {
	start, end := localDay(now)
	rows, err := tx.QueryContext(ctx, `SELECT j.kind,c.source,count(*) FROM dream_cards c JOIN `+todaysJobs+` AND d.card_id=c.id AND `+sinceReset+`
		GROUP BY j.kind,c.source`, account, start.Unix()/86400, start.UnixMilli(), end.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]split{"image": {}, "video": {}}
	for rows.Next() {
		var kind, source string
		var n int
		if err := rows.Scan(&kind, &source, &n); err != nil {
			return nil, err
		}
		s := out[kind]
		switch category(source) {
		case "new":
			s.New += n
		case "comparison":
			s.Comparison += n
		case "existing":
			s.Existing += n
		}
		out[kind] = s
	}
	return out, rows.Err()
}

// configure applies a partial settings change over the account's current settings.
func (s *service) configure(ctx context.Context, a store.Account, patch map[string]json.RawMessage) (accountState, error) {
	return s.change(ctx, a, func(tx *sql.Tx, state *accountState) error {
		rules := s.settings
		current, err := json.Marshal(state.Settings)
		if err != nil {
			return err
		}
		var merged map[string]json.RawMessage
		if err := json.Unmarshal(current, &merged); err != nil {
			return err
		}
		maps.Copy(merged, patch)
		raw, _ := json.Marshal(merged)
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.DisallowUnknownFields()
		var next personal
		if decoder.Decode(&next) != nil {
			return plugin.InputError("Choose one of the offered Dream settings")
		}
		// A saved Pause After Unseen above a since-lowered limit stays saved; the limit applies when read.
		for key, n := range map[string]int{"pauseAfterUnseenImages": next.PauseAfterUnseenImages, "pauseAfterUnseenVideos": next.PauseAfterUnseenVideos} {
			if _, ok := patch[key]; ok && !validUnseen(n, rules, a.Role) {
				return plugin.InputError("Set Pause After Unseen from 1 to " + strconv.Itoa(rules.UnseenLimit))
			}
		}
		if problem := validSettings(next, patch); problem != "" {
			return plugin.InputError(problem)
		}
		state.Settings = next
		return nil
	})
}

func (s *service) pause(ctx context.Context, a store.Account, _ plugin.None) (accountState, error) {
	return s.setPaused(ctx, a, true)
}

func (s *service) resume(ctx context.Context, a store.Account, _ plugin.None) (accountState, error) {
	return s.setPaused(ctx, a, false)
}

func (s *service) setPaused(ctx context.Context, a store.Account, paused bool) (accountState, error) {
	return s.change(ctx, a, func(_ *sql.Tx, state *accountState) error {
		state.own = paused
		return nil
	})
}

// accountNamed is another account an administrator works on (Administration › Users).
type accountNamed struct {
	ID int64 `json:"-" path:"id" label:"account"`
}

func (s *service) owner(ctx context.Context, a store.Account, in accountNamed) (store.Account, error) {
	if a.Role != store.Administrator {
		return store.Account{}, store.ErrForbidden
	}
	owner, err := s.Store.EnabledAccount(ctx, in.ID)
	return owner, plugin.Missing(err, notFound)
}

type pausedState struct {
	Paused bool `json:"paused"`
}

// ownerState reads whether another account's Dream is paused; an account's new Dream starts paused.
func (s *service) ownerState(ctx context.Context, a store.Account, in accountNamed) (pausedState, error) {
	owner, err := s.owner(ctx, a, in)
	if err != nil {
		return pausedState{}, err
	}
	var state accountState
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		state, err = s.readState(ctx, tx, owner)
		return err
	})
	return pausedState{state.Paused}, plugin.Missing(err, notFound)
}

func (s *service) pauseOwner(ctx context.Context, a store.Account, in accountNamed) (accountState, error) {
	return s.setOwnerPaused(ctx, a, in, true)
}

func (s *service) resumeOwner(ctx context.Context, a store.Account, in accountNamed) (accountState, error) {
	return s.setOwnerPaused(ctx, a, in, false)
}

func (s *service) setOwnerPaused(ctx context.Context, a store.Account, in accountNamed, paused bool) (accountState, error) {
	owner, err := s.owner(ctx, a, in)
	if err != nil {
		return accountState{}, err
	}
	state, err := s.setPaused(ctx, owner, paused)
	return state, plugin.Missing(err, notFound)
}

func (s *service) change(ctx context.Context, a store.Account, edit func(*sql.Tx, *accountState) error) (accountState, error) {
	var state accountState
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		if state, err = s.readState(ctx, tx, a); err != nil {
			return err
		}
		if err = edit(tx, &state); err != nil {
			return err
		}
		state.follow(s.settings)
		state.Status, state.Error, state.ResumesAt = learning, "", 0
		if state.off {
			state.Status = off
		} else if state.Paused {
			state.Status = paused
		}
		settings, err := json.Marshal(state.Settings)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,?,?,?)
			ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused,status=excluded.status,settings=excluded.settings,
			error='',resumes_at=0,version=version+1`, a.ID, state.own, state.Status, string(settings))
		return err
	})
	if err != nil {
		return accountState{}, err
	}
	if state.off || state.Paused {
		if err := s.stopWaiting(s.Context, a.ID); err != nil {
			slog.Warn("Dream could not cancel its waiting jobs", "error", err)
		}
	}
	plugin.DreamStateChanged.Publish(s.Publish, a.ID, plugin.DreamState{Status: state.Status, Error: state.Error, ResumesAt: state.ResumesAt, Paused: &state.Paused,
		Settings: (*plugin.DreamSettings)(&state.Settings), Defaults: (*plugin.DreamSettings)(&state.Defaults), Effective: (*plugin.DreamSettings)(&state.Effective)})
	s.signal(a.ID)
	return state, nil
}

// stopWaiting cancels the jobs of the generating cards Studio has sent no job of yet, and puts
// those cards back to wait for Dream to run again. A card with work already sent finishes.
func (s *service) stopWaiting(ctx context.Context, account int64) error {
	waiting := map[int64][]int64{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT d.card_id,d.job_id,j.status FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
			JOIN dream_cards c ON c.id=d.card_id WHERE c.account_id=? AND c.status='generating' AND d.active=1`, account)
		if err != nil {
			return err
		}
		defer rows.Close()
		started := map[int64]bool{}
		for rows.Next() {
			var card, job int64
			var status string
			if err := rows.Scan(&card, &job, &status); err != nil {
				return err
			}
			started[card] = started[card] || status != "queued" || s.Queue.Sent(job)
			waiting[card] = append(waiting[card], job)
		}
		for card, yes := range started {
			if yes {
				delete(waiting, card)
			}
		}
		return rows.Err()
	})
	for card, jobs := range waiting {
		if err != nil {
			break
		}
		if slices.ContainsFunc(jobs, s.Queue.Sent) {
			continue
		}
		var reverted bool
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			// A character put back made nothing, so its day hasn't begun.
			res, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='pending',inputs=json_remove(inputs,'$.character.tried') WHERE id=?1 AND status='generating'
				AND NOT EXISTS (SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=?1 AND d.active=1 AND j.status<>'queued')`, card)
			if err != nil {
				return err
			}
			n, err := res.RowsAffected()
			if err != nil || n == 0 {
				return err
			}
			reverted = true
			_, err = tx.ExecContext(ctx, "UPDATE dream_jobs SET active=0 WHERE card_id=?", card)
			return err
		})
		if err != nil {
			break
		}
		if !reverted {
			continue
		}
		for _, job := range jobs {
			if _, err := s.Queue.Cancel(ctx, account, job); err != nil {
				slog.Warn("Dream could not cancel a waiting job", "job", job, "error", err)
			}
		}
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: card, Status: "pending"})
	}
	return err
}
