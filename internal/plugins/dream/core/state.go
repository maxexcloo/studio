package core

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

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

var (
	targetLengths   = []int{AutoLength, 0, 20, 30}
	longClipChoices = []string{"off", "sometimes", "often"}
	upscaleChoices  = []string{"off", "auto", "2x", "4x"}
	explorations    = []string{"familiar", "balanced", "exploratory"}
)

const mixBudget = 100

// AutoLength is Target Length's Auto: one continuation of each kept clip.
const AutoLength = -1

func defaults() wire.Personal {
	return wire.Personal{
		PauseAfterUnseenImages: 500, PauseAfterUnseenVideos: 250, MixNew: 40, MixComparisons: 30, MixExisting: 30,
		Characters: true, TargetLength: AutoLength, LongClips: "sometimes", UpscaleKept: "off", Exploration: "balanced", LearnCivitai: true, LearnReddit: true,
	}
}

// ComparisonUnseen is the number of waiting comparisons at which Dream stops planning more. They
// wait apart from the feed, so they count apart from the feed's unseen limit. Video comparisons
// cost far more GPU time, so their own waiting lane caps earlier.
const (
	ComparisonUnseen      = 20
	VideoComparisonUnseen = 4
)

// validUnseen allows from 1 to the administrator's limit, and 0 (never wait) for an administrator or
// when the limit is 0.
func validUnseen(n int, rules wire.Settings, role string) bool {
	if n == 0 {
		return rules.UnseenLimit == 0 || role == accounts.Administrator
	}
	return n > 0 && n <= rules.UnseenLimit
}

// validSettings checks the settings a patch leaves.
func validSettings(p wire.Personal, patch map[string]json.RawMessage) string {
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

// Home is where Dream makes kind for this account unless the cloud takes a turn: on Radiance with
// local models, else in the cloud where the account may use it.
func (s *Service) Home(ctx context.Context, a wire.AccountState, kind string) provenance.Provider {
	if !s.Runs(ctx, kind, provenance.ProviderRadiance) && a.CloudAllowed && s.Runs(ctx, kind, provenance.ProviderCloud) {
		return provenance.ProviderCloud
	}
	return provenance.ProviderRadiance
}

func (s *Service) ReadState(ctx context.Context, tx *sql.Tx, account accounts.Account) (wire.AccountState, error) {
	a := wire.AccountState{Paused: true, Status: Paused, CloudAllowed: s.CloudAllowed(account)}
	var saved []byte
	err := tx.QueryRowContext(ctx, `SELECT paused,status,error,resumes_at,version,settings FROM dream_accounts WHERE account_id=?`, account.ID).
		Scan(&a.Paused, &a.Status, &a.Error, &a.ResumesAt, &a.Version, &saved)
	fresh := errors.Is(err, sql.ErrNoRows)
	if err != nil && !fresh {
		return a, err
	}
	if err := tx.QueryRowContext(ctx, "SELECT "+jobs.DreamHeldSQL).Scan(&a.Held); err != nil {
		return a, err
	}
	// Settings › Models are read outside tx, so only once its snapshot has started; they are then
	// never older than the Dream settings read with them.
	if a.Work, _, err = s.Store.Settings.Work(ctx); err != nil {
		return a, err
	}
	if a.OwnLimits, err = readAllocation(ctx, tx, account.ID); err != nil {
		return a, err
	}
	a.Defaults = defaults()
	a.Settings = a.Defaults
	if saved != nil {
		if err := json.Unmarshal(saved, &a.Settings); err != nil {
			return a, err
		}
	}
	rules := s.Settings
	// Never pausing passes the administrator's unseen limit, so only an administrator keeps it.
	if account.Role != accounts.Administrator {
		a.Settings.PauseAfterUnseenImages = cmp.Or(a.Settings.PauseAfterUnseenImages, rules.UnseenLimit)
		a.Settings.PauseAfterUnseenVideos = cmp.Or(a.Settings.PauseAfterUnseenVideos, rules.UnseenLimit)
	}
	// An account's new Dream starts paused, unless the override turns Dream on by default.
	a.OwnPause = a.Paused && !(fresh && rules.Override == "on")
	a.Follow(rules)
	return a, nil
}

// Configure applies a partial settings change over the account's current settings.
func (s *Service) Configure(ctx context.Context, a accounts.Account, patch map[string]json.RawMessage) (wire.AccountState, error) {
	return s.change(ctx, a, func(tx *sql.Tx, state *wire.AccountState) error {
		rules := s.Settings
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
		var next wire.Personal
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

func (s *Service) Pause(ctx context.Context, a accounts.Account, _ plugin.None) (wire.AccountState, error) {
	return s.setPaused(ctx, a, true)
}

func (s *Service) Resume(ctx context.Context, a accounts.Account, _ plugin.None) (wire.AccountState, error) {
	return s.setPaused(ctx, a, false)
}

func (s *Service) setPaused(ctx context.Context, a accounts.Account, paused bool) (wire.AccountState, error) {
	return s.change(ctx, a, func(_ *sql.Tx, state *wire.AccountState) error {
		state.OwnPause = paused
		return nil
	})
}

// AccountNamed is another account an administrator works on (Administration › Users).
type AccountNamed struct {
	ID int64 `json:"-" path:"id" label:"account"`
}

func (s *Service) owner(ctx context.Context, a accounts.Account, in AccountNamed) (accounts.Account, error) {
	if a.Role != accounts.Administrator {
		return accounts.Account{}, accounts.ErrForbidden
	}
	owner, err := s.Store.Accounts.EnabledAccount(ctx, in.ID)
	return owner, plugin.Missing(err, NotFound)
}

// OwnerState reads whether another account's Dream is paused; an account's new Dream starts paused.
func (s *Service) OwnerState(ctx context.Context, a accounts.Account, in AccountNamed) (wire.PausedState, error) {
	owner, err := s.owner(ctx, a, in)
	if err != nil {
		return wire.PausedState{}, err
	}
	var state wire.AccountState
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		state, err = s.ReadState(ctx, tx, owner)
		return err
	})
	return wire.PausedState{Paused: state.Paused}, plugin.Missing(err, NotFound)
}

func (s *Service) PauseOwner(ctx context.Context, a accounts.Account, in AccountNamed) (wire.AccountState, error) {
	return s.SetOwnerPaused(ctx, a, in, true)
}

func (s *Service) ResumeOwner(ctx context.Context, a accounts.Account, in AccountNamed) (wire.AccountState, error) {
	return s.SetOwnerPaused(ctx, a, in, false)
}

func (s *Service) SetOwnerPaused(ctx context.Context, a accounts.Account, in AccountNamed, paused bool) (wire.AccountState, error) {
	owner, err := s.owner(ctx, a, in)
	if err != nil {
		return wire.AccountState{}, err
	}
	state, err := s.setPaused(ctx, owner, paused)
	return state, plugin.Missing(err, NotFound)
}

func (s *Service) change(ctx context.Context, a accounts.Account, edit func(*sql.Tx, *wire.AccountState) error) (wire.AccountState, error) {
	var state wire.AccountState
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		if state, err = s.ReadState(ctx, tx, a); err != nil {
			return err
		}
		if err = edit(tx, &state); err != nil {
			return err
		}
		state.Follow(s.Settings)
		state.Status, state.Error, state.ResumesAt = Learning, "", 0
		if state.TurnedOff {
			state.Status = Off
		} else if state.Paused {
			state.Status = Paused
		}
		settings, err := json.Marshal(state.Settings)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_accounts(account_id,paused,status,settings) VALUES (?,?,?,?)
			ON CONFLICT(account_id) DO UPDATE SET paused=excluded.paused,status=excluded.status,settings=excluded.settings,
			error='',resumes_at=0,version=version+1`, a.ID, state.OwnPause, state.Status, string(settings))
		return err
	})
	if err != nil {
		return wire.AccountState{}, err
	}
	if state.TurnedOff || state.Paused {
		if err := s.stopWaiting(s.Context, a.ID); err != nil {
			slog.Warn("Dream could not cancel its waiting jobs", "error", err)
		}
	}
	plugin.DreamStateChanged.Publish(s.Publish, a.ID, plugin.DreamState{Status: state.Status, Error: state.Error, ResumesAt: state.ResumesAt, Paused: &state.Paused,
		Settings: (*plugin.DreamSettings)(&state.Settings), Defaults: (*plugin.DreamSettings)(&state.Defaults), Effective: (*plugin.DreamSettings)(&state.Effective)})
	s.Signal(a.ID)
	return state, nil
}

// stopWaiting cancels the jobs of the generating cards Studio has sent no job of yet, and puts
// those cards back to wait for Dream to run again. A card with work already sent finishes.
func (s *Service) stopWaiting(ctx context.Context, account int64) error {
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
