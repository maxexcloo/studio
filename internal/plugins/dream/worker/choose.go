package worker

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/generate"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// chooseKind picks the first kind, in order, that may make a card now, with its models: past the
// idle delay, within today's allowance, with models Radiance offers that the person allows and
// that aren't resting. With none, it records why Dream waits, unless Dream is writing ahead.
func (s *Service) chooseKind(ctx context.Context, v snapshot, kinds []string, where func(string) provenance.Provider, held bool, cloudResets time.Time,
	ahead bool, r *core.RadianceModels, now time.Time) (kind string, provider provenance.Provider, selected []string, lean *learn.Leaning, err error) {
	id, state := r.Account.ID, v.state
	var until, rested time.Time
	var resets time.Time
	var unavailable, yielding bool
	limit := "Daily Limit Reached"
	for _, candidate := range kinds {
		if due := v.idleDue(s.Settings.Idle(), now); !due.IsZero() && where(candidate) != provenance.ProviderCloud {
			if until.IsZero() || due.Before(until) {
				until = due
			}
			continue
		}
		full := v.allowance[candidate].Available() == 0
		if full || where(candidate) == provenance.ProviderCloud && held {
			due, reached := tomorrow(now), "Daily Limit Reached"
			if !full {
				due, reached = cmp.Or(cloudResets, now.Add(time.Hour)), cloudLimit
			}
			if resets.IsZero() || due.Before(resets) {
				resets, limit = due, reached
			}
			continue
		}
		// A kind none of whose models Radiance offers now goes to the cloud where it may, or leaves the
		// other kind to go ahead.
		provider = where(candidate)
		if selected, err = r.Selectable(ctx, s.Service, candidate, provider); err != nil {
			return "", "", nil, nil, errors.Join(core.ErrRetry, s.transition(ctx, id, state.Version, core.Offline, "Waiting for Models", time.Time{}))
		}
		if len(selected) == 0 && provider == provenance.ProviderRadiance && !held && s.Runs(ctx, candidate, provenance.ProviderCloud) {
			provider, selected = provenance.ProviderCloud, s.ModelsFor(ctx, candidate, provenance.ProviderCloud)
		}
		if len(selected) == 0 {
			yielding = yielding || v.othersBusy && provider == provenance.ProviderRadiance
			unavailable = true
			continue
		}
		if lean == nil {
			read, err := s.learn.ReadLeaning(ctx, id)
			if err != nil {
				return "", "", nil, nil, err
			}
			lean = &read
		}
		if selected = slices.DeleteFunc(selected, func(m string) bool { return !lean.Allows("model:" + m) }); len(selected) == 0 {
			unavailable = true
			continue
		}
		resting, err := s.resting(ctx, id, candidate, now)
		if err != nil {
			return "", "", nil, nil, err
		}
		if selected = slices.DeleteFunc(selected, func(m string) bool { return !resting[m].IsZero() }); len(selected) == 0 {
			for _, due := range resting {
				if rested.IsZero() || due.Before(rested) {
					rested = due
				}
			}
			continue
		}
		kind, r.Resting = candidate, resting
		break
	}
	// While Dream writes ahead it waits for nothing.
	if kind == "" && !ahead {
		if !until.IsZero() {
			return "", "", nil, nil, s.wait(ctx, id, state.Version, until, "Waiting for Studio to Be Idle")
		}
		if !rested.IsZero() {
			return "", "", nil, nil, s.wait(ctx, id, state.Version, rested, "Resting a Model That Kept Failing")
		}
		if limit == cloudLimit && cloudResets.IsZero() {
			// The provider doesn't say when its quota resets, so nor does Dream.
			s.Schedule(id, resets)
			return "", "", nil, nil, s.transition(ctx, id, state.Version, core.QuotaReached, limit, time.Time{})
		}
		if !resets.IsZero() {
			return "", "", nil, nil, s.limited(ctx, id, state.Version, resets, limit)
		}
		if yielding {
			return "", "", nil, nil, s.poll(ctx, id, state.Version, yieldPoll, "Waiting for Other Work to Finish")
		}
		if unavailable {
			return "", "", nil, nil, errors.Join(core.ErrRetry, s.transition(ctx, id, state.Version, core.Offline, "No Model for Dream", time.Time{}))
		}
	}
	return kind, provider, selected, lean, nil
}

// unwrittenStatus says why Dream has no new idea to make now.
func unwrittenStatus(err error) string {
	switch {
	case errors.Is(err, radiance.ErrNoModel):
		return "Waiting for a Text Model"
	case errors.Is(err, radiance.ErrRefused):
		return "The Text Model Refused an Idea · Trying Another"
	case errors.Is(err, radiance.ErrUnusable):
		return "The Text Model's Idea Wasn't Usable · Trying Another"
	case err != generate.ErrUnwritten:
		return "The Text Model Failed · Trying Again"
	}
	return "Writing New Ideas"
}

// localWriter is the Radiance model that writes Dream's ideas while nobody is here, which it may
// load then; "" while someone is or another model writes.
func (s *Service) localWriter(ctx context.Context, a accounts.Account) string {
	if s.Assistant == nil || s.Assistant.Unattended == nil || !s.Assistant.Unattended(ctx) {
		return ""
	}
	model, _ := s.Assistant.For(s.writer.Writing(ctx, a))
	if modelnames.IsCloud(model) {
		return ""
	}
	return model
}

// sessionMix is what Dream made the account since people's work last changed, such as
// "18 images · 4 videos", or empty before it made any.
func (s *Service) sessionMix(ctx context.Context, account, since int64) (string, error) {
	var images, videos int
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT count(*) FILTER (WHERE kind='image'),count(*) FILTER (WHERE kind='video')
			FROM media WHERE account_id=? AND origin='dream' AND created_at>?`, account, since).Scan(&images, &videos)
	})
	var parts []string
	for _, n := range []struct {
		count int
		kind  string
	}{{images, "image"}, {videos, "video"}} {
		switch {
		case n.count == 1:
			parts = append(parts, "1 "+n.kind)
		case n.count > 1:
			parts = append(parts, fmt.Sprintf("%d %ss", n.count, n.kind))
		}
	}
	return strings.Join(parts, " · "), err
}

// writerName is a Radiance writer model as people read it.
func (s *Service) writerName(ctx context.Context, a accounts.Account, model string) string {
	if models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a); err == nil {
		if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == model }); i >= 0 {
			return radiance.NameOfCard(ctx, s.Store.Models, model, models[i])
		}
	}
	return modelnames.Of(ctx, s.Store.Models, model)
}

// crowdedRest is how long Dream sets a model aside once it couldn't load beside what else the machine
// holds (radiance.Crowded), doubling with each such failure in a row, so its jobs don't keep failing.
const crowdedRest = 30 * time.Minute

// resting is when each of the kind's models that Dream sets aside may run again, those Studio pauses
// for everyone after repeated failures included. A load the machine had no room or time for says
// nothing of the model, so isn't counted towards restAfter.
func (s *Service) resting(ctx context.Context, account int64, kind string, now time.Time) (map[string]time.Time, error) {
	type outcome struct {
		Model   string
		Failed  bool
		Error   string
		At, End int64
	}
	var outcomes []outcome
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT j.model,j.status='failed',j.error,j.created_at,j.updated_at FROM jobs j JOIN dream_jobs d ON d.job_id=j.id
			WHERE j.account_id=? AND j.kind=? AND j.created_at>=? AND j.status IN ('done','failed') ORDER BY j.id DESC`,
			account, kind, now.Add(-restFor).UnixMilli())
		if err != nil {
			return err
		}
		outcomes, err = database.Collect(rows, func(rows *sql.Rows) (outcome, error) {
			var o outcome
			err := rows.Scan(&o.Model, &o.Failed, &o.Error, &o.At, &o.End)
			return o, err
		})
		return err
	})
	recent := map[string][]outcome{}
	// crowded are each model's latest failures in a row to load, which rest it by their own, shorter
	// wait; the queue's pause, which counts them too, rests it as well (below).
	crowded, ended := map[string][]outcome{}, map[string]bool{}
	for _, o := range outcomes {
		if o.Failed && slices.Contains(radiance.Crowded(), o.Error) {
			if !ended[o.Model] {
				crowded[o.Model] = append(crowded[o.Model], o)
			}
			continue
		}
		ended[o.Model] = true
		if len(recent[o.Model]) < restAfter {
			recent[o.Model] = append(recent[o.Model], o)
		}
	}
	out := map[string]time.Time{}
	for model, last := range recent {
		if len(last) == restAfter && !slices.ContainsFunc(last, func(o outcome) bool { return !o.Failed }) {
			out[model] = time.UnixMilli(last[restAfter-1].At).Add(restFor)
		}
	}
	for model, last := range crowded {
		due := time.UnixMilli(last[0].End).Add(min(restFor, crowdedRest<<min(len(last)-1, 4)))
		if due.After(now) && due.After(out[model]) {
			out[model] = due
		}
	}
	if s.Queue != nil {
		for _, paused := range s.Queue.Paused() {
			if due := time.UnixMilli(paused.Until); due.After(out[paused.Model]) {
				out[paused.Model] = due
			}
		}
	}
	return out, err
}

func boolOrder(b bool) int {
	if b {
		return 1
	}
	return 0
}
