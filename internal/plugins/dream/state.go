package dream

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// personal holds an account's own Dream choices, as legacy's Dream settings did.
type personal struct {
	Enabled          bool   `json:"enabled"`
	Images           bool   `json:"images"`
	Videos           bool   `json:"videos"`
	PauseAfterUnseen int    `json:"pauseAfterUnseen"`
	MixNew           int    `json:"mixNew"`
	MixComparisons   int    `json:"mixComparisons"`
	MixExisting      int    `json:"mixExisting"`
	ComparisonSize   string `json:"comparisonSize"`
	Exploration      string `json:"exploration"`
	ImageSeries      string `json:"imageSeries"`
	VideoRemasters   string `json:"videoRemasters"`
	VideoSeconds     int    `json:"videoSeconds"`
}

var (
	comparisonSizes = []string{"auto", "two", "preferThree"}
	explorations    = []string{"adaptive", "familiar", "adventurous"}
	seriesChoices   = []string{"off", "occasional", "moreOften"}
	remasterChoices = []string{"never", "whenEligible"}
	videoSeconds    = []int{0, 5, 8, 10, 15}
)

const mixBudget = 100

func (s *service) defaults(work store.WorkDefaults) personal {
	return personal{
		Enabled: true, PauseAfterUnseen: 60, MixNew: 40, MixComparisons: 30, MixExisting: 30,
		Images: len(s.models("image", provider(work, "image"))) > 0, Videos: len(s.models("video", provider(work, "video"))) > 0,
		ComparisonSize: "auto", Exploration: "adaptive", ImageSeries: "occasional", VideoRemasters: "whenEligible",
	}
}

// provider is where Dream makes kind for every account, as Settings › Where Work Runs says.
func provider(work store.WorkDefaults, kind string) string {
	if work.DreamBackend(kind) == "cloud" {
		return "cloud"
	}
	return "radiance"
}

func (p personal) makes(kind string) bool {
	if kind == "video" {
		return p.Videos
	}
	return p.Images
}

// unseen is the number of waiting cards Dream stops at; 0 never stops.
func (p personal) unseen(rules policy) int {
	limit := p.PauseAfterUnseen
	if limit == 0 || limit > rules.UnseenLimit {
		limit = rules.UnseenLimit
	}
	return limit
}

// validUnseen follows legacy: from 1 to the administrator's limit, or only 0 (never wait) when the limit is 0.
func validUnseen(n int, rules policy) bool {
	if rules.UnseenLimit == 0 {
		return n == 0
	}
	return n >= 1 && n <= rules.UnseenLimit
}

func (s *service) validSettings(p personal, work store.WorkDefaults, a store.Account) string {
	for _, kind := range []string{"image", "video"} {
		provider := provider(work, kind)
		if p.makes(kind) && len(s.models(kind, provider)) == 0 {
			return "Dream has no " + provider + " " + kind + " model configured"
		}
		if p.makes(kind) && provider == "cloud" && !a.Access.Features["cloudModels"] {
			return "Cloud generation is not available to this account"
		}
	}
	mix := []int{p.MixNew, p.MixComparisons, p.MixExisting}
	if slices.Min(mix) < 0 || mix[0]+mix[1]+mix[2] > mixBudget {
		return "Set the Dream mix to whole numbers totalling at most 100"
	}
	if !slices.Contains(comparisonSizes, p.ComparisonSize) || !slices.Contains(explorations, p.Exploration) ||
		!slices.Contains(seriesChoices, p.ImageSeries) || !slices.Contains(remasterChoices, p.VideoRemasters) ||
		!slices.Contains(videoSeconds, p.VideoSeconds) {
		return "Choose one of the offered Dream settings"
	}
	return ""
}

// accountState holds the account's saved settings and, read with the policy, the settings Dream
// follows: the administrator's override and unseen limit apply when read and are never saved.
type accountState struct {
	Paused    bool     `json:"paused"`
	Status    string   `json:"status"`
	Error     string   `json:"error,omitempty"`
	Settings  personal `json:"settings"`
	Effective personal `json:"effective"`
	Version   int64    `json:"-"`
	work      store.WorkDefaults
}

// provider is where Dream makes kind for this account.
func (a accountState) provider(kind string) string { return provider(a.work, kind) }

func (s *service) readState(ctx context.Context, tx *sql.Tx, account int64) (accountState, error) {
	work, err := s.Store.Work(ctx)
	if err != nil {
		return accountState{}, err
	}
	a := accountState{Paused: true, Status: paused, Settings: s.defaults(work), work: work}
	var saved []byte
	err = tx.QueryRowContext(ctx, `SELECT paused,status,error,version,settings FROM dream_accounts WHERE account_id=?`, account).
		Scan(&a.Paused, &a.Status, &a.Error, &a.Version, &saved)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	} else if err == nil {
		err = json.Unmarshal(saved, &a.Settings)
	}
	if err != nil {
		return a, err
	}
	rules, err := s.readPolicy(ctx, tx)
	a.Effective = a.Settings.within(rules)
	return a, err
}

// within is the settings as the policy lets Dream follow them.
func (p personal) within(rules policy) personal {
	switch rules.Override {
	case "on":
		p.Enabled = true
	case "off":
		p.Enabled = false
	}
	p.PauseAfterUnseen = p.unseen(rules)
	return p
}

func (s *service) state(w http.ResponseWriter, r *http.Request, a store.Account) {
	var state accountState
	var images, videos quota
	var counts deckCounts
	var allocated allocation
	var rules policy
	var lastVisit *int64
	now := time.Now()
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		ctx := r.Context()
		var err error
		if state, err = s.readState(ctx, tx, a.ID); err != nil {
			return err
		}
		if rules, err = s.readPolicy(ctx, tx); err != nil {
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
		return tx.QueryRowContext(ctx, "SELECT (SELECT visited_at FROM dream_visits WHERE account_id=?)", a.ID).Scan(&lastVisit)
	})
	if replyError(w, err) {
		locked := []string{}
		if rules.Override != "" {
			locked = append(locked, "enabled")
		}
		plugin.JSON(w, 200, map[string]any{"paused": state.Paused, "status": state.Status, "error": state.Error,
			"settings": state.Settings, "effective": state.Effective, "locked": locked, "defaults": s.defaults(state.work),
			"limits": map[string]any{"imageLimit": rules.ImageLimit, "videoLimit": rules.VideoLimit, "unseenLimit": rules.UnseenLimit, "hardCeiling": rules.HardCeiling},
			"ready":  counts.Image.Ready + counts.Video.Ready, "pending": counts.Image.Pending + counts.Video.Pending, "counts": counts,
			"allocation": allocated, "lastVisit": lastVisit, "image": images, "video": videos,
			"resetsAt": now.UTC().Truncate(24 * time.Hour).Add(24 * time.Hour)})
	}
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
		rules, err := s.readPolicy(r.Context(), tx)
		if err != nil {
			return err
		}
		if _, ok := patch["enabled"]; ok && rules.Override != "" {
			return invalid("An administrator has set whether Dream is on")
		}
		current, err := json.Marshal(state.Settings)
		if err != nil {
			return err
		}
		var merged map[string]json.RawMessage
		if err := json.Unmarshal(current, &merged); err != nil {
			return err
		}
		for key, value := range patch {
			merged[key] = value
		}
		raw, _ := json.Marshal(merged)
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.DisallowUnknownFields()
		var next personal
		if decoder.Decode(&next) != nil {
			return invalid("Choose one of the offered Dream settings")
		}
		// A saved Pause After Unseen above a since-lowered limit stays saved; the limit applies when read.
		if _, ok := patch["pauseAfterUnseen"]; ok && !validUnseen(next.PauseAfterUnseen, rules) {
			return invalid("Set Pause After Unseen from 1 to " + strconv.Itoa(rules.UnseenLimit))
		}
		if problem := s.validSettings(next, state.work, a); problem != "" {
			return invalid(problem)
		}
		state.Settings = next
		return nil
	})
}

func (s *service) pause(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.change(w, r, a, func(_ *sql.Tx, state *accountState) error {
		state.Paused = strings.HasSuffix(r.URL.Path, "/pause")
		return nil
	})
}

func (s *service) change(w http.ResponseWriter, r *http.Request, a store.Account, edit func(*sql.Tx, *accountState) error) {
	ctx := r.Context()
	var state accountState
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		if state, err = s.readState(ctx, tx, a.ID); err != nil {
			return err
		}
		if err = edit(tx, &state); err != nil {
			return err
		}
		state.Status, state.Error = learning, ""
		if state.Paused {
			state.Status = paused
		}
		rules, err := s.readPolicy(ctx, tx)
		if err != nil {
			return err
		}
		state.Effective = state.Settings.within(rules)
		if !state.Effective.Enabled {
			state.Status = off
		}
		settings, err := json.Marshal(state.Settings)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,?,?,?)
			ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused,status=excluded.status,settings=excluded.settings,
			error='',version=version+1`, a.ID, state.Paused, state.Status, string(settings))
		return err
	})
	var refused invalid
	if errors.As(err, &refused) {
		plugin.Problem(w, 400, refused.Error())
		return
	}
	if replyError(w, err) {
		s.Publish(a.ID, "state", state)
		s.signal(a.ID)
		plugin.JSON(w, 200, state)
	}
}
