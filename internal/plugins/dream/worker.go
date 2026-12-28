package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

const (
	learning     = "learning"
	exploring    = "exploring"
	paused       = "paused"
	off          = "off"
	waiting      = "waiting"
	quotaReached = "quota_reached"
	offline      = "offline"
)

var (
	errRetry      = errors.New("retry Studio Dream when Radiance returns")
	errPeopleBusy = errors.New("people's work waits or runs")
	errUnwritten  = errors.New("Dream's idea writer wrote no usable idea")
)

// unconfirmed are the model families and models, as Radiance's cards name them, that the Radiance
// lead hasn't confirmed for Dream, which stay out of its mix.
var unconfirmed = []string{"minimax_h3_image"}

func (s *service) worker(ctx context.Context) {
	s.run(ctx, s.startup, s.step)
}

func (s *service) startup(ctx context.Context) error {
	return s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT a.account_id FROM dream_accounts a WHERE a.paused=0 OR EXISTS
			(SELECT 1 FROM dream_cards c WHERE c.account_id=a.account_id AND c.status='generating')`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				return err
			}
			s.signal(id)
		}
		return rows.Err()
	})
}

// limited holds Dream until a day's limit resets: its own allowance's at local midnight, or the
// cloud's.
func (s *service) limited(ctx context.Context, id, version int64, resets time.Time, message string) error {
	s.schedule(id, resets)
	return s.transition(ctx, id, version, quotaReached, message, resets)
}

// cloudLimit is why Dream waits once the cloud provider's quota reaches Stops Cloud At, where it
// has only cloud models to use.
const cloudLimit = "Waiting for the Cloud Quota to Reset"

// cloudHeld reports whether Dream keeps its work off the cloud, and until when: with no cloud model
// chosen, where the provider reports no quota, or once it has used Stops Cloud At of it.
func (s *service) cloudHeld(ctx context.Context, state accountState) (bool, time.Time) {
	if !state.cloud || s.Cloud == nil || s.Cloud.Quota == nil ||
		len(s.models("image", store.ProviderCloud))+len(s.models("video", store.ProviderCloud)) == 0 {
		return true, time.Time{}
	}
	used, resets, ok := s.Cloud.Quota(ctx)
	return !ok || used >= float64(s.StopsCloud), resets
}

// tomorrow is when Dream's own allowance resets.
func tomorrow(now time.Time) time.Time {
	_, end := localDay(now)
	return end
}

// wait holds Dream until a known time, such as the end of an idle or model switch delay.
func (s *service) wait(ctx context.Context, id, version int64, until time.Time, message string) error {
	s.schedule(id, until)
	return s.transition(ctx, id, version, waiting, message, until)
}

// poll looks again after a while, which says nothing of when Dream resumes.
func (s *service) poll(ctx context.Context, id, version int64, after time.Duration, message string) error {
	s.schedule(id, time.Now().Add(after))
	return s.transition(ctx, id, version, waiting, message, time.Time{})
}

// transition records what Dream is doing, with why it waits and, where known, when it resumes.
// kindTitle names a kind in a status line.
func kindTitle(kind string) string {
	if kind == "video" {
		return "Video"
	}
	return "Image"
}

// counted is a number of things by name, as "1 Image" or "20 Videos".
func counted(n int, noun string) string {
	if n != 1 {
		noun += "s"
	}
	return strconv.Itoa(n) + " " + noun
}

func (s *service) transition(ctx context.Context, id int64, version int64, status, message string, resumes time.Time) error {
	var changed bool
	var at int64
	if !resumes.IsZero() {
		at = resumes.UnixMilli()
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE dream_accounts SET status=?,error=?,resumes_at=? WHERE account_id=? AND version=?
			AND (status IS NOT ? OR error IS NOT ? OR resumes_at IS NOT ?)`, status, message, at, id, version, status, message, at)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		changed = n > 0
		return err
	})
	if changed {
		plugin.DreamStateChanged.Publish(s.Publish, id, plugin.DreamState{Status: status, Error: message, ResumesAt: at})
	}
	return err
}

// reconcile settles each generating card whose jobs have ended: ready with a result, a comparison
// only with every side's, else failed. A comparison whose side ran on another model than it asked
// for, as the cloud's refusal moves it, is withdrawn: its sides would no longer differ as planned.
// A character is ready with all its pictures alone (characterStep makes them in turn).
func (s *service) reconcile(ctx context.Context, account int64) error {
	tried, err := s.rerun(ctx, account)
	if err != nil {
		return err
	}
	seen, _ := json.Marshal(tried)
	type change struct {
		ID      int64
		Status  string
		Project bool
	}
	var changes []change
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A member that failed since rerun looked waits for its next pass.
		rows, err := tx.QueryContext(ctx, `UPDATE dream_cards AS c
		  SET status=CASE WHEN c.source='comparison' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.fallback!='') THEN 'withdrawn'
		    WHEN NOT EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status!='done') THEN 'ready'
		    WHEN c.source!='comparison' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status='done') THEN 'ready' ELSE 'failed' END,
		      error=coalesce((SELECT coalesce(nullif(j.error,''),'Dream generation was stopped')
		      FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		      WHERE d.card_id=c.id AND d.active=1 AND j.status IN ('failed','cancelled') LIMIT 1),'')
		  WHERE c.account_id=?1 AND c.status='generating'
		    AND (c.source!='character' OR (SELECT count(DISTINCT d.label) FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=c.id AND d.active=1 AND j.status='done')=c.members)
		    AND NOT EXISTS (
		        SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=c.id AND d.active=1 AND (j.status IN ('queued','running','cancelling')
		          OR j.status='failed' AND j.temporary=1 AND d.rerun<iif(c.source='comparison',1,2) AND j.id NOT IN (SELECT value FROM json_each(?2))))
		  RETURNING id,status,project_id IS NOT NULL`, account, string(seen))
		if err != nil {
			return err
		}
		changes, err = store.Collect(rows, func(rows *sql.Rows) (change, error) {
			var c change
			err := rows.Scan(&c.ID, &c.Status, &c.Project)
			return c, err
		})
		return err
	})
	if err == nil {
		for _, c := range changes {
			plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: c.ID, Status: c.Status})
			if c.Status == "ready" && s.Models.Vision != "" {
				// qualityStep also scores project-brief adherence and gallery captions in one vision
				// call, signalling s.reviews only if brief_score was omitted.
				s.quality.signal(account)
			}
		}
		if slices.ContainsFunc(changes, func(c change) bool { return c.Status == "withdrawn" }) {
			s.discardWithdrawn(ctx, account)
		}
	}
	return err
}

// rerun runs each generating card's member that failed for a reason that may pass once more, in
// its place on the card, while Dream runs and today's allowance has room. One that fails again, or
// whose model couldn't load (radiance.LoadFailed), runs a last time on the closest working model
// Dream may use; a comparison's side keeps its model.
func (s *service) rerun(ctx context.Context, account int64) (tried []int64, err error) {
	type member struct {
		Card, Job  int64
		Label      string
		Comparison bool
		Reruns     int
	}
	var failed []member
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT d.card_id,d.job_id,d.label,c.source='comparison',d.rerun FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
			JOIN dream_cards c ON c.id=d.card_id WHERE c.account_id=? AND c.status='generating' AND d.active=1 AND d.rerun<iif(c.source='comparison',1,2)
			AND j.status='failed' AND j.temporary=1`, account)
		if err != nil {
			return err
		}
		failed, err = store.Collect(rows, func(rows *sql.Rows) (member, error) {
			var m member
			err := rows.Scan(&m.Card, &m.Job, &m.Label, &m.Comparison, &m.Reruns)
			return m, err
		})
		return err
	})
	tried = make([]int64, len(failed))
	for i, m := range failed {
		tried[i] = m.Job
	}
	if err != nil || len(failed) == 0 {
		return tried, err
	}
	a, err := s.Store.EnabledAccount(ctx, account)
	if errors.Is(err, sql.ErrNoRows) {
		return tried, nil
	}
	if err != nil {
		return tried, err
	}
	for _, m := range failed {
		old, err := s.Store.JobRequest(ctx, account, m.Job)
		if err == nil {
			reruns := m.Reruns + 1
			if !m.Comparison && (m.Reruns > 0 || radiance.LoadFailed(old.Error)) {
				moved, ok := s.Queue.Closest(ctx, a, old, s.models(old.Kind, store.ProviderRadiance))
				switch {
				case ok:
					// The switch is the member's last run.
					moved.ID, reruns = old.ID, 2
					old = moved
				case m.Reruns > 0:
					continue
				}
			}
			err = s.readmit(ctx, a, m.Card, m.Label, reruns, old)
		}
		if err != nil && ctx.Err() != nil {
			return tried, ctx.Err()
		}
		// A member Studio can't run again now stays failed with the card.
		if err != nil && !errors.Is(err, errConflict) {
			slog.Warn("Dream could not run a failed member again", "card", m.Card, "job", m.Job, "error", err)
		}
	}
	return tried, nil
}

// readmit queues a failed member's job again in its place on its card, as its reruns-th rerun.
func (s *service) readmit(ctx context.Context, a store.Account, card int64, label string, reruns int, old store.Job) error {
	jobs := []store.Job{{Kind: old.Kind, Provider: old.Provider, Model: old.Model, Request: old.Request, References: old.References,
		LoRATriggers: old.LoRATriggers, UpscaleAfter: old.UpscaleAfter, Enhance: old.Enhance, ResultTitle: old.ResultTitle, Fallback: old.Fallback, History: old.History.Before(), ParentID: old.ParentID, SetID: old.SetID,
		GroupID: old.GroupID, Origin: old.Origin, OriginRef: old.OriginRef, OriginDetail: old.OriginDetail, Action: old.Action}}
	return s.Queue.AdmitBatch(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		state, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		allowed, err := s.allowance(ctx, tx, a.ID, state.Effective, old.Kind, time.UnixMilli(jobs[0].CreatedAt))
		if err != nil {
			return err
		}
		if state.Paused || allowed.available() == 0 {
			return errConflict
		}
		result, err := tx.ExecContext(ctx, `UPDATE dream_jobs SET active=0 WHERE job_id=? AND active=1
			AND (SELECT status FROM dream_cards WHERE id=?)='generating'`, old.ID, card)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return cmp.Or(err, errConflict)
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,label,rerun) VALUES (?,?,?,?)", card, jobs[0].ID, label, reruns)
		return err
	})
}

// yieldPoll is how often Dream looks again while people's work on Radiance keeps it waiting.
const yieldPoll = 30 * time.Second

// snapshot is what one scheduling step reads before it decides.
type snapshot struct {
	state accountState
	// pending are the cards waiting to run, and loved the kinds that made a love card lately, whose
	// love cards let the rest of the mix go ahead.
	pending []card
	loved   map[string]bool
	// lapsed are the cards that failed over a day ago, which leave the deck by themselves.
	lapsed     []int64
	deck       deckCounts
	generating int
	allowance  map[string]quota
	// peopleJob is when anyone's non-Dream work last changed, and peopleActive whether any such
	// job still waits or runs.
	peopleJob    int64
	peopleActive bool
	// othersBusy is whether anyone's own work on Radiance waits or runs, while which Dream uses only
	// resident models.
	othersBusy bool
	run        run
}

// peopleBusy reports whether anyone's own work, anything a person asked for including Chat's,
// waits unheld or runs on Radiance. Dream keeps writing and admitting cards meanwhile, as the queue
// holds Dream's jobs until people's work is done.
func peopleBusy(ctx context.Context, tx *sql.Tx) (busy bool, err error) {
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM jobs WHERE origin!='dream' AND provider='radiance'
	    AND (status IN ('running','cancelling') OR (status='queued' AND NOT `+store.HeldJobSQL+`)))`).Scan(&busy)
	return busy, err
}

// yields is errPeopleBusy while anyone's own work waits or runs on Radiance and a Radiance job's
// model isn't resident, so Dream never loads a model under people's work.
func yields(ctx context.Context, tx *sql.Tx, provider store.Provider, jobs []store.Job, resident map[string]bool) error {
	others, err := peopleBusy(ctx, tx)
	if err == nil && (others && provider == store.ProviderRadiance && slices.ContainsFunc(jobs, func(j store.Job) bool { return !resident[j.Model] })) {
		err = errPeopleBusy
	}
	return err
}

// lapsedFailures are the account's failed cards from over a day ago. A card records no time of
// failing, so it lapses a day after it was made and its jobs last changed.
func lapsedFailures(ctx context.Context, tx *sql.Tx, account int64, now time.Time) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.id FROM dream_cards c WHERE c.account_id=?1 AND c.status='failed' AND c.created_at<?2
	    AND NOT EXISTS (SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND j.updated_at>=?2)`,
		account, now.Add(-24*time.Hour).UnixMilli())
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

func (s *service) read(ctx context.Context, a store.Account) (snapshot, error) {
	account := a.ID
	v := snapshot{allowance: map[string]quota{}, loved: map[string]bool{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if v.state, err = s.readState(ctx, tx, a); err != nil {
			return err
		}
		if err = tx.QueryRowContext(ctx, `SELECT coalesce(sum(status='generating' AND (source!='character' OR EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=dream_cards.id AND d.active=1 AND j.status IN ('queued','running','cancelling')))),0),
		    coalesce((SELECT max(updated_at) FROM jobs WHERE origin!='dream'),0),
		    EXISTS(SELECT 1 FROM jobs WHERE origin!='dream' AND (status IN ('running','cancelling') OR (status='queued' AND NOT `+store.HeldJobSQL+`)))
		    FROM dream_cards WHERE account_id=?1`, account).Scan(&v.generating, &v.peopleJob, &v.peopleActive); err != nil {
			return err
		}
		// Someone writing in the composer or Chat is here as much as their last job.
		v.peopleJob = max(v.peopleJob, s.Queue.Attended())
		if v.run, err = s.readRun(ctx, tx, account); err != nil {
			return err
		}
		if v.othersBusy, err = peopleBusy(ctx, tx); err != nil {
			return err
		}
		if v.deck, err = s.deck(ctx, tx, account); err != nil {
			return err
		}
		if v.lapsed, err = lapsedFailures(ctx, tx, account, time.Now()); err != nil {
			return err
		}
		// Each kind, provider and love cards have their own room, so many of one never hide the others.
		// A clip written without a picture goes after those that animate one they like.
		rows, err := tx.QueryContext(ctx, `SELECT id,format,members,source,kind,prompt,reason,source_id,parent_card,project_id,provider,inputs
		    FROM (SELECT *,row_number() OVER (PARTITION BY kind,provider,source='love' ORDER BY plain,id) AS place
		        FROM (SELECT *,kind='video' AND source IN ('explore','taste') AS plain FROM dream_cards WHERE account_id=? AND status='pending' AND source!='character'))
		    WHERE place<=20 ORDER BY source='love' DESC,plain,id`, account)
		if err != nil {
			return err
		}
		if v.pending, err = store.Collect(rows, func(rows *sql.Rows) (c card, err error) {
			var inputs []byte
			err = rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Kind, &c.Prompt, &c.Reason,
				&c.SourceID, &c.ParentCard, &c.ProjectID, &c.Provider, &inputs)
			c.Inputs = inputs
			return c, err
		}); err != nil {
			return err
		}
		for _, kind := range []string{"image", "video"} {
			if v.allowance[kind], err = s.allowance(ctx, tx, account, v.state.Effective, kind, time.Now()); err != nil {
				return err
			}
			var loved bool
			if err := tx.QueryRowContext(ctx, `SELECT coalesce(max(source='love'),0) FROM (SELECT c.source FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
			    WHERE c.account_id=? AND c.kind=? GROUP BY c.id ORDER BY max(d.job_id) DESC LIMIT ?)`, account, kind, loveEvery-1).Scan(&loved); err != nil {
				return err
			}
			v.loved[kind] = loved
		}
		return nil
	})
	return v, err
}

// idleDue is when Dream may run after anyone's non-Dream work, or zero when already past delay.
func (v snapshot) idleDue(delay time.Duration, now time.Time) time.Time {
	if delay <= 0 {
		return time.Time{}
	}
	if v.peopleActive {
		return now.Add(delay)
	}
	if due := time.UnixMilli(v.peopleJob).Add(delay); now.Before(due) {
		return due
	}
	return time.Time{}
}

// loveEvery is how many cards of a kind Dream makes for each love card, while it has others to make.
const loveEvery = 4

// kinds lists the media kinds Dream may make next: the kind of an unfinished Radiance run, then
// the one furthest behind its daily limit.
func (v snapshot) kinds(s *service) []string {
	var out []string
	for _, kind := range []string{"image", "video"} {
		if v.state.makes(s.settings, kind) && s.runs(kind, s.home(v.state, kind)) {
			out = append(out, kind)
		}
	}
	return ordered(out, func(kind string) float64 {
		q := v.allowance[kind]
		if q.Limit == 0 {
			return 1
		}
		return float64(q.Used) / float64(q.Limit)
	}, v.run, func(kind string) bool { return s.home(v.state, kind) == store.ProviderRadiance })
}

// ordered sorts kinds by share, least first, putting the kind of an unfinished run on Radiance
// first.
func ordered(kinds []string, share func(string) float64, r run, local func(string) bool) []string {
	slices.SortStableFunc(kinds, func(a, b string) int {
		switch {
		case share(a) < share(b):
			return -1
		case share(a) > share(b):
			return 1
		}
		return 0
	})
	if i := slices.Index(kinds, r.kind); i > 0 && r.continues(r.kind) && local(r.kind) {
		kinds = slices.Insert(slices.Delete(kinds, i, i+1), 0, r.kind)
	}
	return kinds
}

// step does an account's next piece of work, trying the other kind where the first has nothing to make.
func (s *service) step(ctx context.Context, id int64) error {
	return s.stepWithout(ctx, id, nil, false)
}

// stepWithout is a step that leaves out the kinds already found to have nothing to make, tight where
// one of them had only a card too large for what today allows.
func (s *service) stepWithout(ctx context.Context, id int64, bare []string, tight bool) error {
	if err := s.reconcile(ctx, id); err != nil {
		return err
	}
	if err := s.tryLanded(ctx, id); err != nil {
		return err
	}
	a, err := s.Store.EnabledAccount(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	v, err := s.read(ctx, a)
	if err != nil {
		return err
	}
	if err := s.withdraw(ctx, id, "failed", v.lapsed); err != nil {
		return err
	}
	state := v.state
	switch {
	case state.off:
		return s.transition(ctx, id, state.Version, off, "", time.Time{})
	case state.Paused:
		return nil
	case !a.Access.Features["dream"]:
		return s.transition(ctx, id, state.Version, paused, "Dream Access Is Off", time.Time{})
	}
	// What Dream has started finishes; only new work waits for its hours.
	if opens := s.hours.Next(time.Now()); !opens.IsZero() {
		return s.wait(ctx, id, state.Version, opens, "Waiting for Dream's Hours")
	}
	if stepped, err := s.characterStep(ctx, a, v, time.Now()); err != nil || stepped {
		return err
	}
	// Dream keeps a card generating for each of Radiance's GPUs; once all are taken it writes one
	// card ahead for each kind, so the next starts as soon as one finishes.
	ahead := v.generating > 0 && v.generating >= s.slots(ctx)
	now := time.Now()
	if err := s.upscaleNext(ctx, a, state, v.idleDue(s.settings.idle(), now).IsZero(), now); err != nil {
		return err
	}
	// A pending card whose kind's daily limit was set to 0 since, or whose provider can no longer make it, is
	// withdrawn; a card on the other provider waits for its turn.
	var stale []int64
	v.pending = slices.DeleteFunc(v.pending, func(c card) bool {
		off := !state.makes(s.settings, c.Kind) || !s.runs(c.Kind, c.Provider) || c.Provider == store.ProviderCloud && !state.cloud
		if off {
			stale = append(stale, c.ID)
		}
		return off
	})
	if err := s.withdraw(ctx, id, "pending", stale); err != nil {
		return err
	}
	var loves []card
	until, _ := s.unwritten.Load(id)
	rest, _ := until.(time.Time)
	resting := now.Before(rest)
	v.pending = slices.DeleteFunc(v.pending, func(c card) bool {
		held := c.Source == "love" && (v.loved[c.Kind] || resting)
		if held {
			loves = append(loves, c)
		}
		return held
	})
	// Each kind's feed cards and the comparisons stop at their own unseen limits; a full kind
	// leaves the other going, and only comparisons can still use a full kind.
	kinds := v.kinds(s)
	limitOf := func(kind string) int { return state.Effective.unseen(s.settings, kind) }
	readyOf := func(kind string) int {
		if kind == "video" {
			return v.deck.Video.Ready
		}
		return v.deck.Image.Ready
	}
	kindFull := func(kind string) bool { return limitOf(kind) > 0 && readyOf(kind) >= limitOf(kind) }
	comparisonsFull := v.deck.Image.Comparisons+v.deck.Video.Comparisons >= comparisonUnseen
	var unseen string
	for _, kind := range kinds {
		if kindFull(kind) {
			if unseen != "" {
				unseen += " and "
			}
			unseen += counted(limitOf(kind), kindTitle(kind))
		}
	}
	if unseen != "" {
		unseen = "Waiting on " + unseen + " to Judge"
	} else {
		unseen = "Waiting on " + counted(comparisonUnseen, "Comparison") + " to Judge"
	}
	// Judging what waits lets a kind with nothing else to make go on.
	blocked := comparisonsFull && state.Effective.MixComparisons > 0 || slices.ContainsFunc(kinds, kindFull)
	if comparisonsFull || state.Effective.MixComparisons == 0 {
		open := slices.DeleteFunc(slices.Clone(kinds), kindFull)
		if len(kinds) > 0 && len(open) == 0 {
			return s.transition(ctx, id, state.Version, waiting, unseen, time.Time{})
		}
		kinds = open
	}
	if len(v.pending)+len(loves) == 0 && state.Effective.MixNew+state.Effective.MixComparisons+state.Effective.MixExisting == 0 {
		return s.transition(ctx, id, state.Version, waiting, "Every Mix Source Is Off", time.Time{})
	}
	if len(bare) > 0 {
		kinds = slices.DeleteFunc(slices.Clone(kinds), func(kind string) bool { return slices.Contains(bare, kind) })
		switch {
		case len(kinds) > 0:
		case ahead:
			return nil
		case blocked:
			return s.transition(ctx, id, state.Version, waiting, unseen, time.Time{})
		case tight:
			return s.limited(ctx, id, state.Version, tomorrow(now), "Daily Limit Reached")
		default:
			return s.poll(ctx, id, state.Version, bareRetry, "Nothing to Make From Your Mix")
		}
	}
	// Kinds with a card already waiting go first, or last while Dream writes ahead; an unfinished
	// run keeps its kind first.
	has := func(kind string) bool {
		return slices.ContainsFunc(v.pending, func(c card) bool { return c.Kind == kind })
	}
	if ahead || len(kinds) == 0 || kinds[0] != v.run.kind || !v.run.continues(v.run.kind) || s.home(state, v.run.kind) != store.ProviderRadiance {
		slices.SortStableFunc(kinds, func(x, y string) int {
			if ahead {
				return boolOrder(has(x)) - boolOrder(has(y))
			}
			return boolOrder(has(y)) - boolOrder(has(x))
		})
	}
	if len(kinds) == 0 {
		for _, kind := range []string{"image", "video"} {
			if state.makes(s.settings, kind) {
				return s.transition(ctx, id, state.Version, waiting, "No "+kindTitle(kind)+" Model for Dream", time.Time{})
			}
		}
		return s.transition(ctx, id, state.Version, waiting, "Both Daily Limits Are 0", time.Time{})
	}
	// Local models come first: the cloud makes a kind's cards while the GPUs are busy with people's
	// own work or all of Dream's, while Dream would wait for Studio to be idle, or where only cloud
	// models of the kind are chosen, and only while the provider's quota is under Stops Cloud At.
	held, resets := s.cloudHeld(ctx, state)
	where := func(kind string) store.Provider {
		if held || !state.cloud || !s.runs(kind, store.ProviderCloud) {
			return s.home(state, kind)
		}
		if !s.runs(kind, store.ProviderRadiance) || v.othersBusy || ahead || !v.idleDue(s.settings.idle(), now).IsZero() {
			return store.ProviderCloud
		}
		return store.ProviderRadiance
	}
	r := &radianceModels{account: a, othersBusy: v.othersBusy}
	kind, provider, selected, lean, err := s.chooseKind(ctx, v, kinds, where, held, resets, ahead, r, now)
	if err != nil || kind == "" || ahead && has(kind) && provider != store.ProviderCloud {
		return err
	}
	listed, cards := r.listed, r.cards
	// cloudModels are the kind's cloud models the person may use, which a card written for the
	// cloud keeps while the quota has room, and which a Radiance kind adds to its new ideas where
	// Taste leans to cloud results.
	var cloudModels []string
	if provider == store.ProviderRadiance && !held && state.cloud {
		cloudModels = slices.DeleteFunc(slices.Clone(s.models(kind, store.ProviderCloud)), func(m string) bool { return !lean.allows("model:" + m) })
	}
	extra := cloudModels
	if lean.steering.TraitLean("cloud") <= 1 {
		extra = nil
	}
	// A model takes LoRAs, of its family, only where its capabilities say so, as in the composer.
	families := map[string]string{}
	for _, model := range listed {
		if cards[model.ID].LoRAs {
			families[model.ID] = model.Metadata.FamilyName
		}
	}
	allowance := v.allowance[kind]
	full := func(source string) bool {
		if source == "comparison" {
			return comparisonsFull || (kind == "video" && v.deck.Video.Comparisons >= videoComparisonUnseen)
		}
		return kindFull(kind)
	}
	// A pending card too large for what today allows waits for tomorrow while smaller cards go ahead,
	// as does one on a provider not making the kind now.
	fits := func(c card) bool {
		return c.Kind == kind && !c.rests(r.resting) && c.Members <= allowance.available() && !full(c.Source) &&
			(c.Provider == provider || c.Provider == store.ProviderCloud && len(cloudModels) > 0)
	}
	i := slices.IndexFunc(v.pending, fits)
	written := i >= 0
	// Only writing a card reads the LoRA catalogue.
	var catalogue map[string][]string
	propose := func(before card) (card, error) {
		if provider == store.ProviderRadiance && catalogue == nil {
			read, err := s.loraCatalogue(ctx, a, state.Version, slices.DeleteFunc(slices.Clone(selected), func(m string) bool { return families[m] == "" }))
			if err != nil {
				return card{}, err
			}
			catalogue = map[string][]string{}
			for model, names := range read {
				catalogue[model] = slices.DeleteFunc(names, func(name string) bool { return !lean.allows("lora:" + name) })
			}
		}
		available := allowance.available()
		// A comparison loads only LoRA stacks Radiance has confirmed; one it hasn't is asked about once
		// its model is open.
		var confirmed func(model string, stack []string) bool
		if provider == store.ProviderRadiance {
			confirmed = func(model string, stack []string) bool {
				if s.Radiance.KeptLoRAFit(ctx, model, stack...) {
					return true
				}
				s.unjudged.Store(model, stack)
				return false
			}
		}
		return s.propose(ctx, a, state, kind, provider, selected, extra, cards, available, catalogue, families, confirmed,
			s.shapes(ctx, a, kind, provider, selected, cards), *lean, full, before)
	}
	// While nobody is here and a Radiance model writes, Dream writes a run before making it.
	if writer := s.localWriter(ctx, a); writer != "" && !ahead && provider == store.ProviderRadiance {
		written := 0
		for _, c := range v.pending {
			if fits(c) {
				written++
			}
		}
		// The run's model is chosen as it is written, so the one that needs the longest run decides.
		want := shortestRun
		for _, model := range selected {
			want = max(want, s.runLength(ctx, kind, model))
		}
		if s.writesRun(id, kind, written, min(want, allowance.available()), now) {
			_, err := propose(card{})
			if err == nil {
				s.signal(id)
				message := "Writing Ideas on " + s.writerName(ctx, a, writer)
				if mix, err := s.sessionMix(ctx, id, v.peopleJob); err != nil {
					return err
				} else if mix != "" {
					message += " · This Session: " + mix
				}
				return s.transition(ctx, id, state.Version, waiting, message, time.Time{})
			}
			if !errors.Is(err, errNothing) && !errors.Is(err, errUnwritten) {
				return err
			}
			s.endPhase(id)
			if errors.Is(err, errUnwritten) && written == 0 {
				return s.poll(ctx, id, state.Version, writerRetry, unwrittenStatus(err))
			}
		}
	}
	var pending card
	if i >= 0 {
		pending = v.pending[i]
		// More Like This, a series, a continuation or a remaster goes before a card written ahead, and
		// an animation in place of a clip written without a picture.
		if !slices.Contains([]string{"steer", "series", "extend", "remaster"}, pending.Source) {
			if first, err := propose(pending); err == nil {
				// The animation is made in the plain clip's place, not ahead of it.
				if first.Source == "animate" {
					if err := s.withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
						return err
					}
				}
				pending = first
				written = false
			} else if !errors.Is(err, errNothing) {
				return err
			}
		}
	} else {
		pending, err = propose(card{})
		if ahead && errors.Is(err, errUnwritten) {
			return nil
		}
		if errors.Is(err, errNothing) || errors.Is(err, errUnwritten) {
			// With nothing else to make, a love card needn't let the mix go ahead.
			if i := slices.IndexFunc(loves, fits); i >= 0 {
				pending, written, err = loves[i], true, nil
			}
		}
		if errors.Is(err, errUnwritten) {
			return s.poll(ctx, id, state.Version, writerRetry, unwrittenStatus(err))
		}
		if errors.Is(err, errNothing) {
			large := func(c card) bool { return c.Kind == kind && c.Members > allowance.available() }
			return s.stepWithout(ctx, id, append(bare, kind), tight || errors.Is(err, errTight) || slices.ContainsFunc(v.pending, large))
		}
		if err != nil {
			return err
		}
		if ahead && provider != store.ProviderCloud {
			var in inputs
			if json.Unmarshal(pending.Inputs, &in) == nil && in.Model != "" && s.Queue != nil {
				s.Queue.Preload(radiance.WithBackground(ctx), in.Model)
			}
			// The other kind may write ahead too.
			s.signal(id)
			return nil
		}
	}
	// Taste may have learnt an avoidance since the card was written, or its writer may have failed and
	// left its source's prompt.
	if pending.unwanted(lean.steering.Phrases()) {
		if err := s.withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
			return err
		}
		if written {
			s.signal(id)
			return nil
		}
		return s.poll(ctx, id, state.Version, writerRetry, "Writing New Ideas")
	}
	models := selected
	if pending.Provider != provider {
		models = cloudModels
	}
	if pending.Source == "love" {
		if pending.Kind == "image" {
			err = s.writeLovePrompts(ctx, a, &pending, models, lean.steering)
		} else {
			err = s.writeLoveClip(ctx, a, &pending, models, cards, state.work.VideoSeconds, state.Effective.LongClips, lean.steering)
		}
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(err, radiance.ErrRefused):
			return s.failCard(ctx, id, pending.ID, "The text model declined to write new takes of this idea")
		case errors.Is(err, radiance.ErrUnusable):
			return s.failCard(ctx, id, pending.ID, "The text model couldn't write usable new takes of this idea")
		case errors.Is(err, sql.ErrNoRows):
			return s.failCard(ctx, id, pending.ID, errSource.Error())
		case err != nil:
			// Others go ahead of it until the writer is asked again, unless there were none.
			s.unwritten.Store(id, now.Add(writerRetry))
			if slices.ContainsFunc(loves, func(c card) bool { return c.ID == pending.ID }) {
				return s.poll(ctx, id, state.Version, writerRetry, unwrittenStatus(unwritten(err)))
			}
			s.signal(id)
			return nil
		}
	}
	jobs, err := s.makeJobs(ctx, a, pending, models, families, cards, state.work.VideoSeconds, *lean)
	// A card whose model isn't resident waits while people's work runs rather than failing.
	if errors.Is(err, errLimits) && v.othersBusy && pending.Provider == store.ProviderRadiance {
		return s.poll(ctx, id, state.Version, yieldPoll, "Waiting for Other Work to Finish")
	}
	if errors.Is(err, errLimits) || errors.Is(err, errSource) {
		return s.failCard(ctx, id, pending.ID, err.Error())
	}
	if errors.Is(err, errLoRAs) || errors.Is(err, errSame) {
		if err := s.withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
			return err
		}
		s.signal(id)
		return nil
	}
	if err != nil {
		return err
	}
	if pending.Provider == store.ProviderRadiance && s.settings.IdleMinutes > 0 && kind == "image" {
		if due, err := s.switchDue(ctx, jobs, listed, s.settings); err != nil {
			return err
		} else if now.Before(due) {
			return s.wait(ctx, id, state.Version, due, "Waiting to Change Models While Studio Is Busy")
		}
	}
	resident := map[string]bool{}
	for _, model := range listed {
		resident[model.ID] = model.State == "resident"
	}
	return s.admit(ctx, a, state.Version, pending, jobs, limitOf(kind), resident)
}

// admit queues a card's jobs and marks it generating, unless Dream's state changed, people asked
// for work on a model Dream would load, today's allowance or the card's lane is full meanwhile.
// Lane is the unseen limit of the card's kind, which a comparison replaces with its own.
func (s *service) admit(ctx context.Context, a store.Account, version int64, pending card, jobs []store.Job, lane int, resident map[string]bool) error {
	id := a.ID
	comparison := pending.Source == "comparison"
	if comparison {
		lane = comparisonUnseen
	}
	err := s.Queue.AdmitBatch(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		stateNow, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if stateNow.Paused || stateNow.Version != version {
			return errConflict
		}
		// People may have asked for work since the snapshot, while ideas were written.
		if err := yields(ctx, tx, pending.Provider, jobs, resident); err != nil {
			return err
		}
		allowed, err := s.allowance(ctx, tx, id, stateNow.Effective, pending.Kind, time.UnixMilli(jobs[0].CreatedAt))
		if err != nil {
			return err
		}
		if allowed.available() < len(jobs) {
			return errQuota
		}
		var actual int64
		err = tx.QueryRowContext(ctx, `UPDATE dream_cards SET status='generating',error='' WHERE id=?1 AND account_id=?2
		    AND status='pending' AND (?3=0 OR (SELECT count(*) FROM dream_cards c WHERE c.account_id=?2 AND c.status='ready'
		    AND `+apart+`=?4 AND (?4 OR c.kind=?5)) < ?3)
		    AND (NOT ?4 OR ?5!='video' OR (SELECT count(*) FROM dream_cards c WHERE c.account_id=?2 AND c.status='ready'
		    AND c.kind='video' AND `+apart+`=1) < ?6) RETURNING id`, pending.ID, id, lane, comparison, pending.Kind, videoComparisonUnseen).Scan(&actual)
		if errors.Is(err, sql.ErrNoRows) {
			return errConflict
		}
		if err != nil {
			return err
		}
		for i, job := range jobs {
			if _, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,label) VALUES (?,?,?)", actual, job.ID, labels(pending)[i]); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, errQuota) {
		return s.limited(ctx, id, version, tomorrow(time.Now()), "Daily Limit Reached")
	}
	// The next step reads people's work and waits for it.
	if errors.Is(err, errPeopleBusy) {
		s.signal(id)
		return nil
	}
	// The next step reads what changed meanwhile.
	if errors.Is(err, errConflict) {
		s.signal(id)
		return nil
	}
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return s.admissionFailed(ctx, id, pending.ID, err)
	}
	plugin.DreamCardChanged.Publish(s.Publish, id, plugin.DreamCard{ID: pending.ID, Status: "generating"})
	// The next step fills another GPU or writes ahead.
	s.signal(id)
	status := learning
	if pending.Source == "explore" {
		status = exploring
	}
	return s.transition(ctx, id, version, status, "", time.Time{})
}

// radianceModels is Radiance's catalogue as one step reads it, once, with the models' cards and
// Library names.
type radianceModels struct {
	account    store.Account
	othersBusy bool
	listed     []radiance.Model
	cards      map[string]queue.Capabilities
	named      map[string]string
	unreviewed map[string]bool
	// resting are the chosen kind's models Dream sets aside, until when.
	resting map[string]time.Time
}

// selectable is a kind's configured models that Radiance offers now, or with none configured every
// model of the kind Radiance offers that a reviewed Library model record names, each pool once
// rather than its members. While anyone's own work on Radiance waits or runs, only resident models, so Dream
// loads nothing then.
func (r *radianceModels) selectable(ctx context.Context, s *service, kind string, provider store.Provider) ([]string, error) {
	selected := slices.Clone(s.models(kind, provider))
	if provider != store.ProviderRadiance {
		return selected, nil
	}
	if r.listed == nil {
		var err error
		if r.listed, err = s.Radiance.Catalogue(ctx, s.Store, r.account); err != nil {
			return nil, err
		}
		if r.cards, err = library.Capabilities(ctx, s.Store, r.listed); err != nil {
			return nil, err
		}
		if r.named, err = library.ModelNames(ctx, s.Store); err != nil {
			return nil, err
		}
		if r.unreviewed, err = s.Store.Unreviewed(ctx, "models"); err != nil {
			return nil, err
		}
	}
	offered := map[string]bool{}
	for _, model := range r.listed {
		if r.othersBusy && model.State != "resident" || slices.Contains(unconfirmed, model.Metadata.FamilyName) || slices.Contains(unconfirmed, model.ID) {
			continue
		}
		if kind == "video" && model.Capabilities.Video || kind == "image" && model.Capabilities.Image {
			offered[model.ID] = true
			if len(s.DreamModels) == 0 && !model.Member && r.named[model.ID] != "" && !r.unreviewed[model.ID] {
				selected = append(selected, model.ID)
			}
		}
	}
	return slices.DeleteFunc(selected, func(name string) bool { return !offered[name] }), nil
}

// chooseKind picks the first kind, in order, that may make a card now, with its models: past the
// idle delay, within today's allowance, with models Radiance offers that the person allows and
// that aren't resting. With none, it records why Dream waits, unless Dream is writing ahead.
func (s *service) chooseKind(ctx context.Context, v snapshot, kinds []string, where func(string) store.Provider, held bool, cloudResets time.Time,
	ahead bool, r *radianceModels, now time.Time) (kind string, provider store.Provider, selected []string, lean *leaning, err error) {
	id, state := r.account.ID, v.state
	var until, rested time.Time
	var resets time.Time
	var unavailable, yielding bool
	limit := "Daily Limit Reached"
	for _, candidate := range kinds {
		if due := v.idleDue(s.settings.idle(), now); !due.IsZero() && where(candidate) != store.ProviderCloud {
			if until.IsZero() || due.Before(until) {
				until = due
			}
			continue
		}
		full := v.allowance[candidate].available() == 0
		if full || where(candidate) == store.ProviderCloud && held {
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
		if selected, err = r.selectable(ctx, s, candidate, provider); err != nil {
			return "", "", nil, nil, errors.Join(errRetry, s.transition(ctx, id, state.Version, offline, "Waiting for Models", time.Time{}))
		}
		if len(selected) == 0 && provider == store.ProviderRadiance && !held && s.runs(candidate, store.ProviderCloud) {
			provider, selected = store.ProviderCloud, s.models(candidate, store.ProviderCloud)
		}
		if len(selected) == 0 {
			yielding = yielding || v.othersBusy && provider == store.ProviderRadiance
			unavailable = true
			continue
		}
		if lean == nil {
			read, err := s.readLeaning(ctx, id)
			if err != nil {
				return "", "", nil, nil, err
			}
			lean = &read
		}
		if selected = slices.DeleteFunc(selected, func(m string) bool { return !lean.allows("model:" + m) }); len(selected) == 0 {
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
		kind, r.resting = candidate, resting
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
			s.schedule(id, resets)
			return "", "", nil, nil, s.transition(ctx, id, state.Version, quotaReached, limit, time.Time{})
		}
		if !resets.IsZero() {
			return "", "", nil, nil, s.limited(ctx, id, state.Version, resets, limit)
		}
		if yielding {
			return "", "", nil, nil, s.poll(ctx, id, state.Version, yieldPoll, "Waiting for Other Work to Finish")
		}
		if unavailable {
			return "", "", nil, nil, errors.Join(errRetry, s.transition(ctx, id, state.Version, offline, "No Model for Dream", time.Time{}))
		}
	}
	return kind, provider, selected, lean, nil
}

// bareRetry is how soon Dream looks again once its mix has nothing to make.
const bareRetry = 10 * time.Minute

// writerRetry is how soon Dream asks its idea writer again after it wrote no usable idea.
const writerRetry = time.Minute

// slots is how many Dream cards may generate at once: one for each of Radiance's GPUs as its fleet
// reports them, or one while the fleet can't be read.
func (s *service) slots(ctx context.Context) int {
	if s.Radiance == nil {
		return 1
	}
	fleet, err := s.Radiance.FleetLoad(ctx)
	if err != nil {
		return 1
	}
	return max(1, len(fleet.Cards))
}

// unwritten is errUnwritten with why the writer failed, where that is known.
func unwritten(cause error) error {
	if cause == nil {
		return errUnwritten
	}
	return fmt.Errorf("%w: %w", errUnwritten, cause)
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
	case err != errUnwritten:
		return "The Text Model Failed · Trying Again"
	}
	return "Writing New Ideas"
}

// localWriter is the Radiance model that writes Dream's ideas while nobody is here, which it may
// load then; "" while someone is or another model writes.
func (s *service) localWriter(ctx context.Context, a store.Account) string {
	if s.Assistant == nil || s.Assistant.Unattended == nil || !s.Assistant.Unattended(ctx) || s.namedWriter(ctx, a) != "" {
		return ""
	}
	model, _ := s.Assistant.For(radiance.WithSteadyModel(radiance.WithBackground(ctx)))
	if radiance.CloudModel(model) {
		return ""
	}
	return model
}

// sessionMix is what Dream made the account since people's work last changed, such as
// "18 images · 4 videos", or empty before it made any.
func (s *service) sessionMix(ctx context.Context, account, since int64) (string, error) {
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
func (s *service) writerName(ctx context.Context, a store.Account, model string) string {
	if models, err := s.Radiance.Catalogue(ctx, s.Store, a); err == nil {
		if i := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == model }); i >= 0 {
			return radiance.NameOfCard(ctx, s.Store, model, models[i])
		}
	}
	return radiance.NameOfModel(ctx, s.Store, model)
}

// failCard fails one card that cannot be made, with its reason, and moves on to the next.
func (s *service) failCard(ctx context.Context, account, id int64, message string) error {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='failed',error=? WHERE id=? AND account_id=? AND status='pending'`, message, id, account)
		return err
	})
	if err == nil {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "failed", Error: message})
		s.signal(account)
	}
	return err
}

// admissionAttempts is how often Dream tries to admit a card before failing it.
const admissionAttempts = 3

// admissionRefused reports whether an admission error is a permanent refusal of the card's request
// (such as an invalid prompt, admission guard refusal or disallowed access) rather than a
// transient store, network, model-availability or provider error.
func admissionRefused(err error) bool {
	_, feature := errors.AsType[store.FeatureError](err)
	return errors.Is(err, queue.ErrInvalidJob) || errors.Is(err, queue.ErrReference) ||
		errors.Is(err, store.ErrModelAccess) || errors.Is(err, store.ErrForbidden) ||
		errors.Is(err, radiance.ErrRefused) || errors.Is(err, safety.ErrRefused) || feature
}

// admissionFailed counts a failed admission against its card, failing the card after
// admissionAttempts; until then the scheduler retries with backoff. Permanent refusals withdraw
// the pending card immediately so Dream moves on to a fresh idea without cluttering the menu.
func (s *service) admissionFailed(ctx context.Context, account, id int64, cause error) error {
	if admissionRefused(cause) {
		if err := s.withdraw(ctx, account, "pending", []int64{id}); err != nil {
			return err
		}
		slog.Warn("Dream withdrew card refused by admission guard", "account", account, "card", id, "error", cause)
		s.signal(account)
		return nil
	}
	var attempts int
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET attempts=attempts+1 WHERE id=? AND account_id=? RETURNING attempts`, id, account).Scan(&attempts)
	})
	if err != nil {
		return err
	}
	if attempts >= admissionAttempts {
		return s.failCard(ctx, account, id, "Studio could not admit this Dream card: "+cause.Error())
	}
	return cause
}

// withdraw takes cards still in status out of the deck.
func (s *service) withdraw(ctx context.Context, account int64, status string, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	list, _ := json.Marshal(ids)
	var withdrawn []int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `UPDATE dream_cards SET status='withdrawn' WHERE account_id=? AND status=?
			AND id IN (SELECT value FROM json_each(?)) RETURNING id`, account, status, string(list))
		if err != nil {
			return err
		}
		withdrawn, err = store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		return err
	})
	for _, id := range withdrawn {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "withdrawn"})
	}
	return err
}

// restAfter failures in a row within restFor set a model aside from Dream until the earliest of
// them is restFor old.
const (
	restAfter = 3
	restFor   = 6 * time.Hour
)

// crowdedRest is how long Dream sets a model aside once it couldn't load beside what else the machine
// holds (radiance.Crowded), doubling with each such failure in a row, so its jobs don't keep failing.
const crowdedRest = 30 * time.Minute

// resting is when each of the kind's models that Dream sets aside may run again, those Studio pauses
// for everyone after repeated failures included. A load the machine had no room or time for says
// nothing of the model, so isn't counted towards restAfter.
func (s *service) resting(ctx context.Context, account int64, kind string, now time.Time) (map[string]time.Time, error) {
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
		outcomes, err = store.Collect(rows, func(rows *sql.Rows) (outcome, error) {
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

// switchDue is when Dream may change the Radiance image model: once the queue has been idle for the
// switch delay since the last work on another model. Models already resident in Radiance need no
// switch delay.
func (s *service) switchDue(ctx context.Context, jobs []store.Job, listed []radiance.Model, rules settings) (time.Time, error) {
	if len(listed) > 0 {
		resident := map[string]bool{}
		for _, m := range listed {
			if m.State == "resident" {
				resident[m.ID] = true
			}
		}
		if len(jobs) > 0 && !slices.ContainsFunc(jobs, func(j store.Job) bool { return !resident[j.Model] }) {
			return time.Time{}, nil
		}
	}
	var loaded string
	var busy bool
	var idleSince int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		// +status keeps SQLite on jobs_updated, newest first, rather than sorting every finished job.
		err := tx.QueryRowContext(ctx, `SELECT coalesce((SELECT model FROM jobs WHERE kind='image' AND provider='radiance' AND +status IN ('running','done')
			ORDER BY updated_at DESC,id DESC LIMIT 1),''),
			EXISTS(SELECT 1 FROM jobs WHERE origin!='dream' AND (status IN ('running','cancelling') OR (status='queued' AND NOT `+store.HeldJobSQL+`))),
			coalesce((SELECT max(updated_at) FROM jobs WHERE origin!='dream'),0)`).Scan(&loaded, &busy, &idleSince)
		return err
	})
	if err != nil || loaded == "" || !slices.ContainsFunc(jobs, func(j store.Job) bool { return j.Model != loaded }) {
		return time.Time{}, err
	}
	since := time.UnixMilli(max(idleSince, s.Queue.Attended()))
	if busy {
		since = time.Now()
	}
	return since.Add(time.Duration(rules.IdleMinutes) * time.Minute), nil
}

func trimPrompt(prompt string) string {
	for i := range prompt {
		if i >= 3500 {
			return prompt[:i]
		}
	}
	return prompt
}

func sentence(text string) string {
	text = strings.TrimSpace(text)
	if text == "" || strings.HasSuffix(text, ".") {
		return text
	}
	return text + "."
}

func boolOrder(b bool) int {
	if b {
		return 1
	}
	return 0
}
