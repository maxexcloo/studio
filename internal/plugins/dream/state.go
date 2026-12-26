package dream

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// personal holds an account's own Dream choices.
type personal struct {
	Images bool `json:"images"`
	Videos bool `json:"videos"`
	// PauseAfterUnseenImages and PauseAfterUnseenVideos are the unseen cards of each kind Dream stops at.
	PauseAfterUnseenImages int `json:"pauseAfterUnseenImages"`
	PauseAfterUnseenVideos int `json:"pauseAfterUnseenVideos"`
	// NeverPause keeps Dream making cards however many wait unseen.
	NeverPause     bool `json:"neverPause"`
	MixNew         int  `json:"mixNew"`
	MixComparisons int  `json:"mixComparisons"`
	MixExisting    int  `json:"mixExisting"`
	// TargetLength is the length in seconds Dream continues a clip to after each Keep or Like; 0 is
	// off and autoLength extends each kept clip once.
	TargetLength int `json:"targetLength"`
	// LongClips is how often Dream draws a long multi-beat clip on a model that makes them: off,
	// sometimes or often.
	LongClips string `json:"longClips"`
	// UpscaleKept upscales results kept or liked this past week 2x, 4x or, on auto, images to a 4K
	// long side and clips 2x, on the first upscaler that takes them, one at a time while the
	// account's own work is idle, or is off.
	UpscaleKept string `json:"upscaleKept"`
	// Exploration is how far new ideas stray from what they like: familiar, balanced or exploratory.
	Exploration string `json:"exploration"`
	// LearnCivitai and LearnReddit let project suggestions learn from what the person saved there.
	LearnCivitai bool `json:"learnCivitai"`
	LearnReddit  bool `json:"learnReddit"`
}

var (
	targetLengths   = []int{autoLength, 0, 20, 30}
	longClipChoices = []string{"off", "sometimes", "often"}
	upscaleChoices  = []string{"off", "auto", "2x", "4x"}
	explorations    = []string{"familiar", "balanced", "exploratory"}
)

const mixBudget = 100

// autoLength is Target Length's Auto: one continuation of each kept clip.
const autoLength = -1

func (s *service) defaults(state accountState) personal {
	return personal{
		PauseAfterUnseenImages: 500, PauseAfterUnseenVideos: 250, MixNew: 40, MixComparisons: 30, MixExisting: 30,
		Images: s.runs("image", s.home(state, "image")), Videos: s.runs("video", s.home(state, "video")),
		TargetLength: autoLength, LongClips: "sometimes", UpscaleKept: "auto", Exploration: "balanced", LearnCivitai: true, LearnReddit: true,
	}
}

func (p personal) makes(kind string) bool {
	if kind == "video" {
		return p.Videos
	}
	return p.Images
}

// unseen is the number of waiting cards of kind Dream stops at; 0 never stops.
func (p personal) unseen(rules settings, kind string) int {
	if p.NeverPause {
		return 0
	}
	limit := p.PauseAfterUnseenImages
	if kind == "video" {
		limit = p.PauseAfterUnseenVideos
	}
	if limit == 0 || limit > rules.UnseenLimit {
		limit = rules.UnseenLimit
	}
	return limit
}

// comparisonUnseen is the number of waiting comparisons at which Dream stops planning more. They
// wait apart from the feed, so they count apart from the feed's unseen limit. Video comparisons
// cost far more GPU time, so their own waiting lane caps earlier.
const (
	comparisonUnseen      = 20
	videoComparisonUnseen = 4
)

// validUnseen allows from 1 to the administrator's limit, or only 0 (never wait) when the limit is 0.
func validUnseen(n int, rules settings) bool {
	if rules.UnseenLimit == 0 {
		return n == 0
	}
	return n >= 1 && n <= rules.UnseenLimit
}

// validSettings checks the settings a patch leaves; Make Images or Make Videos is refused only when
// the patch turns it on without a model where Dream runs.
func (s *service) validSettings(p personal, state accountState, patch map[string]json.RawMessage) string {
	for _, kind := range []string{"image", "video"} {
		if _, ok := patch[kind+"s"]; ok && p.makes(kind) && !s.runs(kind, s.home(state, kind)) {
			return "Dream has no " + kind + " model configured"
		}
	}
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
	Paused bool   `json:"paused"`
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
}

// home is where Dream makes kind for this account unless the cloud takes a turn: on Radiance with
// local models, else in the cloud where the account may use it.
func (s *service) home(a accountState, kind string) store.Provider {
	if !s.runs(kind, store.ProviderRadiance) && a.cloud && s.runs(kind, store.ProviderCloud) {
		return store.ProviderCloud
	}
	return store.ProviderRadiance
}

func (s *service) readState(ctx context.Context, tx *sql.Tx, account store.Account) (accountState, error) {
	a := accountState{Paused: true, Status: paused, cloud: s.Enabled("cloud") && account.Access.Features["cloudModels"]}
	var saved []byte
	err := tx.QueryRowContext(ctx, `SELECT paused,status,error,resumes_at,version,settings FROM dream_accounts WHERE account_id=?`, account.ID).
		Scan(&a.Paused, &a.Status, &a.Error, &a.ResumesAt, &a.Version, &saved)
	fresh := errors.Is(err, sql.ErrNoRows)
	if err != nil && !fresh {
		return a, err
	}
	// Settings › Models are read outside tx, so only once its snapshot has started; they are then
	// never older than the Dream settings read with them.
	if a.work, _, err = s.Store.Work(ctx); err != nil {
		return a, err
	}
	a.Defaults = s.defaults(a)
	a.Settings = a.Defaults
	if saved != nil {
		if err := json.Unmarshal(saved, &a.Settings); err != nil {
			return a, err
		}
	}
	// Never Pause passes the administrator's unseen limit, so only an administrator keeps it.
	a.Settings.NeverPause = a.Settings.NeverPause && account.Role == store.Administrator
	rules := s.settings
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

func (s *service) state(w http.ResponseWriter, r *http.Request, a store.Account) {
	var state accountState
	var images, videos quota
	var counts deckCounts
	var allocated allocation
	var today map[string]split
	rules := s.settings
	var lastVisit *int64
	var cloudToday int
	now := time.Now()
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		ctx := r.Context()
		var err error
		if state, err = s.readState(ctx, tx, a); err != nil {
			return err
		}
		if images, err = s.allowance(ctx, tx, a.ID, "image", now); err != nil {
			return err
		}
		if videos, err = s.allowance(ctx, tx, a.ID, "video", now); err != nil {
			return err
		}
		if counts, err = s.deck(ctx, tx, a.ID); err != nil {
			return err
		}
		if allocated, err = readAllocation(ctx, tx, a.ID); err != nil {
			return err
		}
		if today, err = madeToday(ctx, tx, a.ID, now); err != nil {
			return err
		}
		start, end := localDay(now)
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM `+todaysJobs+` AND j.provider='cloud'`, a.ID, nil, start.UnixMilli(), end.UnixMilli()).
			Scan(&cloudToday); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "SELECT (SELECT since FROM dream_visits WHERE account_id=?)", a.ID).Scan(&lastVisit)
	})
	if replyError(w, err) {
		locked := []string{}
		if rules.Override == "off" {
			locked = append(locked, "paused")
		}
		_, tomorrow := localDay(now)
		plugin.JSON(w, 200, map[string]any{"paused": state.Paused, "status": state.Status, "error": state.Error, "resumesAt": state.ResumesAt,
			"settings": state.Settings, "effective": state.Effective, "locked": locked, "defaults": s.defaults(state),
			"limits": map[string]any{"imageLimit": rules.ImageLimit, "videoLimit": rules.VideoLimit, "unseenLimit": rules.UnseenLimit},
			"ready":  counts.Image.Ready + counts.Video.Ready, "pending": counts.Image.Pending + counts.Video.Pending, "counts": counts,
			"allocation": allocated, "lastVisit": lastVisit, "image": images, "video": videos,
			"resetsAt": tomorrow, "today": today, "cloud": s.cloudStatusOf(r.Context(), state, cloudToday)})
	}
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
	if !state.cloud || len(s.models("image", store.ProviderCloud))+len(s.models("video", store.ProviderCloud)) == 0 {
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

// invalid is a settings change Dream refuses, with the reason shown to the person.
type invalid string

func (e invalid) Error() string { return string(e) }

// configure applies a partial settings change over the account's current settings.
func (s *service) configure(w http.ResponseWriter, r *http.Request, a store.Account) {
	var patch map[string]json.RawMessage
	if !plugin.Decode(w, r, &patch) {
		return
	}
	s.change(w, r, a, func(tx *sql.Tx, state *accountState) error {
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
			return invalid("Choose one of the offered Dream settings")
		}
		// A saved Pause After Unseen above a since-lowered limit stays saved; the limit applies when read.
		for key, n := range map[string]int{"pauseAfterUnseenImages": next.PauseAfterUnseenImages, "pauseAfterUnseenVideos": next.PauseAfterUnseenVideos} {
			if _, ok := patch[key]; ok && !validUnseen(n, rules) {
				return invalid("Set Pause After Unseen from 1 to " + strconv.Itoa(rules.UnseenLimit))
			}
		}
		if _, ok := patch["neverPause"]; ok && next.NeverPause && a.Role != store.Administrator {
			return invalid("Only administrators can turn off Dream's pause")
		}
		if problem := s.validSettings(next, *state, patch); problem != "" {
			return invalid(problem)
		}
		state.Settings = next
		return nil
	})
}

func (s *service) pause(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.change(w, r, a, func(_ *sql.Tx, state *accountState) error {
		state.own = strings.HasSuffix(r.URL.Path, "/pause")
		return nil
	})
}

// ownerState is an administrator's read of, pause of or resume of another account's Dream
// (Administration › Users); an account's new Dream starts paused.
func (s *service) ownerState(w http.ResponseWriter, r *http.Request, a store.Account) {
	if a.Role != store.Administrator {
		replyError(w, store.ErrForbidden)
		return
	}
	id, ok := plugin.PathID(w, r, "id", "account")
	if !ok {
		return
	}
	owner, err := s.Store.EnabledAccount(r.Context(), id)
	if !replyError(w, err) {
		return
	}
	if r.Method == http.MethodGet {
		var paused bool
		err = s.Store.Read(r.Context(), func(tx *sql.Tx) error {
			state, err := s.readState(r.Context(), tx, owner)
			paused = state.Paused
			return err
		})
		if replyError(w, err) {
			plugin.JSON(w, 200, map[string]bool{"paused": paused})
		}
		return
	}
	s.pause(w, r, owner)
}

func (s *service) change(w http.ResponseWriter, r *http.Request, a store.Account, edit func(*sql.Tx, *accountState) error) {
	ctx := r.Context()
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
	if refused, ok := errors.AsType[invalid](err); ok {
		plugin.Problem(w, 400, refused.Error())
		return
	}
	if replyError(w, err) {
		if state.off || state.Paused {
			if err := s.stopWaiting(s.Context, a.ID); err != nil {
				slog.Warn("Dream could not cancel its waiting jobs", "error", err)
			}
		}
		s.Publish(a.ID, "state", state)
		s.signal(a.ID)
		plugin.JSON(w, 200, state)
	}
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
			res, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='pending' WHERE id=?1 AND status='generating'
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
		s.Publish(account, "card", map[string]any{"id": card, "status": "pending"})
	}
	return err
}
