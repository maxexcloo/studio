package worker

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/generate"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

var errPeopleBusy = errors.New("people's work waits or runs")

// yieldPoll is how often Dream looks again while people's work on Radiance keeps it waiting.
const yieldPoll = 30 * time.Second

// snapshot is what one scheduling step reads before it decides.
type snapshot struct {
	state wire.AccountState
	// pending are the cards waiting to run, and loved the kinds that made a love or saved card lately,
	// whose love and saved cards let the rest of the mix go ahead. stale are the saved cards to withdraw.
	pending []wire.Card
	loved   map[string]bool
	stale   []int64
	// lapsed are the cards that failed over a day ago, which leave the deck by themselves.
	lapsed     []int64
	deck       wire.DeckCounts
	generating int
	allowance  map[string]wire.Quota
	// peopleJob is when anyone's non-Dream work last changed, and peopleActive whether any such
	// job still waits or runs.
	peopleJob    int64
	peopleActive bool
	// othersBusy is whether anyone's own work on Radiance waits or runs, while which Dream uses only
	// resident models.
	othersBusy bool
	run        learn.Run
	// looked is the character being made as settleCharacter left it, once every picture of theirs has
	// been looked at, and nil until then.
	looked *wire.Card
}

// peopleBusy reports whether anyone's own work, anything a person asked for including Chat's,
// waits unheld or runs on Radiance. Dream keeps writing and admitting cards meanwhile, as the queue
// holds Dream's jobs until people's work is done.
func peopleBusy(ctx context.Context, tx *sql.Tx) (busy bool, err error) {
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM jobs WHERE origin!='dream' AND provider='radiance'
	    AND (status IN ('running','cancelling') OR (status='queued' AND NOT `+jobs.HeldJobSQL+`)))`).Scan(&busy)
	return busy, err
}

// yields is errPeopleBusy while anyone's own work waits or runs on Radiance and a Radiance job's
// model isn't resident, so Dream never loads a model under people's work.
func yields(ctx context.Context, tx *sql.Tx, provider provenance.Provider, batch []jobs.Job, resident map[string]bool) error {
	others, err := peopleBusy(ctx, tx)
	if err == nil && (others && provider == provenance.ProviderRadiance && slices.ContainsFunc(batch, func(j jobs.Job) bool { return !resident[j.Model] })) {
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
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

func (s *Service) read(ctx context.Context, a accounts.Account) (snapshot, error) {
	account := a.ID
	v := snapshot{allowance: map[string]wire.Quota{}, loved: map[string]bool{}}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if v.state, err = s.ReadState(ctx, tx, a); err != nil {
			return err
		}
		if err = tx.QueryRowContext(ctx, `SELECT coalesce(sum(status='generating' AND (source!='character' OR EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		        WHERE d.card_id=dream_cards.id AND d.active=1 AND j.status IN ('queued','running','cancelling')))),0),
		    coalesce((SELECT max(updated_at) FROM jobs WHERE origin!='dream'),0),
		    EXISTS(SELECT 1 FROM jobs WHERE origin!='dream' AND (status IN ('running','cancelling') OR (status='queued' AND NOT `+jobs.HeldJobSQL+`)))
		    FROM dream_cards WHERE account_id=?1`, account).Scan(&v.generating, &v.peopleJob, &v.peopleActive); err != nil {
			return err
		}
		// Someone writing in the composer or Chat is here as much as their last job.
		v.peopleJob = max(v.peopleJob, s.Queue.Attended())
		if v.run, err = s.learn.ReadRun(ctx, tx, account); err != nil {
			return err
		}
		if v.othersBusy, err = peopleBusy(ctx, tx); err != nil {
			return err
		}
		if v.deck, err = s.deck.Deck(ctx, tx, account); err != nil {
			return err
		}
		if v.lapsed, err = lapsedFailures(ctx, tx, account, time.Now()); err != nil {
			return err
		}
		if v.stale, err = staleSaved(ctx, tx, account, s.SavedSites(v.state.Settings)); err != nil {
			return err
		}
		// Each kind, provider, and love and saved cards have their own room, so many of one never hide the others.
		// A clip written without a picture goes after those that animate one they like (card.plain).
		rows, err := tx.QueryContext(ctx, `SELECT id,format,members,source,kind,prompt,reason,source_id,parent_card,project_id,provider,inputs
		    FROM (SELECT *,row_number() OVER (PARTITION BY kind,provider,CASE WHEN source IN ('love','saved') THEN source END ORDER BY plain,id) AS place
		        FROM (SELECT *,kind='video' AND source='taste' AND provider!='cloud' AS plain FROM dream_cards WHERE account_id=? AND status='pending' AND source!='character'))
		    WHERE place<=20 ORDER BY source IN ('love','saved') DESC,plain,id`, account)
		if err != nil {
			return err
		}
		if v.pending, err = database.Collect(rows, func(rows *sql.Rows) (c wire.Card, err error) {
			var inputs []byte
			err = rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Kind, &c.Prompt, &c.Reason,
				&c.SourceID, &c.ParentCard, &c.ProjectID, &c.Provider, &inputs)
			c.Inputs = inputs
			return c, err
		}); err != nil {
			return err
		}
		for _, kind := range []string{"image", "video"} {
			if v.allowance[kind], err = s.Allowance(ctx, tx, account, v.state.Effective, kind, time.Now()); err != nil {
				return err
			}
			var loved bool
			if err := tx.QueryRowContext(ctx, `SELECT coalesce(max(source IN ('love','saved')),0) FROM (SELECT c.source FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
			    WHERE c.account_id=? AND c.kind=? GROUP BY c.id ORDER BY max(d.job_id) DESC LIMIT ?)`, account, kind, loveEvery-1).Scan(&loved); err != nil {
				return err
			}
			v.loved[kind] = loved
			// Love and saved cards share a lane by turns while both wait, love first.
			var last string
			if err := tx.QueryRowContext(ctx, `SELECT c.source FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
			    WHERE c.account_id=? AND c.kind=? AND c.source IN ('love','saved') ORDER BY d.job_id DESC LIMIT 1`, account, kind).Scan(&last); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			first := "love"
			if last == "love" {
				first = "saved"
			}
			slices.SortStableFunc(v.pending, func(x, y wire.Card) int {
				if x.Kind != kind || y.Kind != kind || !paced(x) || !paced(y) {
					return 0
				}
				return boolOrder(y.Source == first) - boolOrder(x.Source == first)
			})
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

// loveEvery is how many cards of a kind Dream makes for each love or saved card, while it has others to make.
const loveEvery = 4

// paced reports whether a card waits in the lane of those a like or a save asked for.
func paced(c wire.Card) bool { return c.Source == "love" || c.Source == "saved" }

// kinds lists the media kinds Dream may make next: the kind of an unfinished Radiance run, then
// the one furthest behind its daily limit.
func (v snapshot) kinds(ctx context.Context, s *Service) []string {
	var out []string
	for _, kind := range []string{"image", "video"} {
		if v.state.Makes(s.Settings, kind) && s.Runs(ctx, kind, s.Home(ctx, v.state, kind)) {
			out = append(out, kind)
		}
	}
	return ordered(out, func(kind string) float64 {
		q := v.allowance[kind]
		if q.Limit == 0 {
			return 1
		}
		return float64(q.Used) / float64(q.Limit)
	}, v.run, func(kind string) bool { return s.Home(ctx, v.state, kind) == provenance.ProviderRadiance })
}

// ordered sorts kinds by share, least first, putting the kind of an unfinished run on Radiance
// first.
func ordered(kinds []string, share func(string) float64, r learn.Run, local func(string) bool) []string {
	slices.SortStableFunc(kinds, func(a, b string) int {
		switch {
		case share(a) < share(b):
			return -1
		case share(a) > share(b):
			return 1
		}
		return 0
	})
	if i := slices.Index(kinds, r.Kind); i > 0 && r.Continues(r.Kind) && local(r.Kind) {
		kinds = slices.Insert(slices.Delete(kinds, i, i+1), 0, r.Kind)
	}
	return kinds
}

// step does an account's next piece of work, trying the other kind where the first has nothing to make.
func (s *Service) step(ctx context.Context, id int64) error {
	return s.stepWithout(ctx, id, nil, false)
}

// stepWithout is a step that leaves out the kinds already found to have nothing to make, tight where
// one of them had only a card too large for what today allows.
func (s *Service) stepWithout(ctx context.Context, id int64, bare []string, tight bool) error {
	if err := s.reconcile(ctx, id); err != nil {
		return err
	}
	if err := s.projects.TryLanded(ctx, id); err != nil {
		return err
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, id)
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
	if err := s.Withdraw(ctx, id, "failed", v.lapsed); err != nil {
		return err
	}
	if err := s.Withdraw(ctx, id, "pending", v.stale); err != nil {
		return err
	}
	v.pending = slices.DeleteFunc(v.pending, func(c wire.Card) bool { return slices.Contains(v.stale, c.ID) })
	state := v.state
	// What Dream has started finishes, though it is paused or outside its hours; only new work waits.
	settled, looked, err := s.settleCharacter(ctx, a, state, time.Now())
	if err != nil || settled {
		return err
	}
	v.looked = looked
	switch {
	case state.TurnedOff:
		return s.transition(ctx, id, state.Version, core.Off, "", time.Time{})
	// Resuming Dream for every account wakes it (resumed).
	case state.Stopped():
		return nil
	case !a.Access.Features["dream"]:
		return s.transition(ctx, id, state.Version, core.Paused, "Dream Access Is Off", time.Time{})
	}
	if opens := s.Hours.Next(time.Now()); !opens.IsZero() {
		return s.wait(ctx, id, state.Version, opens, "Waiting for Dream's Hours")
	}
	if stepped, err := s.characterStep(ctx, a, v, time.Now()); err != nil || stepped {
		return err
	}
	// Dream keeps a card generating for each of Radiance's GPUs; once all are taken it writes one
	// card ahead for each kind, so the next starts as soon as one finishes.
	ahead := v.generating > 0 && v.generating >= s.Slots(ctx)
	now := time.Now()
	if err := s.review.UpscaleNext(ctx, a, state, v.idleDue(s.Settings.Idle(), now).IsZero(), now); err != nil {
		return err
	}
	// A pending card whose kind's daily limit was set to 0 since, or whose provider can no longer make it, is
	// withdrawn; a card on the other provider waits for its turn.
	var stale []int64
	v.pending = slices.DeleteFunc(v.pending, func(c wire.Card) bool {
		off := !state.Makes(s.Settings, c.Kind) || !s.Runs(ctx, c.Kind, c.Provider) || c.Provider == provenance.ProviderCloud && !state.CloudAllowed
		if off {
			stale = append(stale, c.ID)
		}
		return off
	})
	if err := s.Withdraw(ctx, id, "pending", stale); err != nil {
		return err
	}
	// One a vision model is yet to look at is written once it has.
	v.pending = slices.DeleteFunc(v.pending, func(c wire.Card) bool { return s.generate.Looking(c.ID) })
	var loves []wire.Card
	until, _ := s.unwritten.Load(id)
	rest, _ := until.(time.Time)
	resting := now.Before(rest)
	v.pending = slices.DeleteFunc(v.pending, func(c wire.Card) bool {
		held := paced(c) && (v.loved[c.Kind] || resting)
		if held {
			loves = append(loves, c)
		}
		return held
	})
	// Each kind's feed cards and the comparisons stop at their own unseen limits; a full kind
	// leaves the other going, and only comparisons can still use a full kind.
	kinds := v.kinds(ctx, s)
	limitOf := func(kind string) int { return state.Effective.Unseen(s.Settings, kind) }
	readyOf := func(kind string) int {
		if kind == "video" {
			return v.deck.Video.Ready
		}
		return v.deck.Image.Ready
	}
	kindFull := func(kind string) bool { return limitOf(kind) > 0 && readyOf(kind) >= limitOf(kind) }
	comparisonsFull := v.deck.Image.Comparisons+v.deck.Video.Comparisons >= core.ComparisonUnseen
	var unseen string
	for _, kind := range kinds {
		if kindFull(kind) {
			if unseen != "" {
				unseen += " and "
			}
			unseen += core.Counted(limitOf(kind), core.KindTitle(kind))
		}
	}
	if unseen != "" {
		unseen = "Waiting on " + unseen + " to Judge"
	} else {
		unseen = "Waiting on " + core.Counted(core.ComparisonUnseen, "Comparison") + " to Judge"
	}
	// Judging what waits lets a kind with nothing else to make go on.
	blocked := comparisonsFull && state.Effective.MixComparisons > 0 || slices.ContainsFunc(kinds, kindFull)
	if comparisonsFull || state.Effective.MixComparisons == 0 {
		open := slices.DeleteFunc(slices.Clone(kinds), kindFull)
		if len(kinds) > 0 && len(open) == 0 {
			return s.transition(ctx, id, state.Version, core.Waiting, unseen, time.Time{})
		}
		kinds = open
	}
	if len(v.pending)+len(loves) == 0 && state.Effective.MixNew+state.Effective.MixComparisons+state.Effective.MixExisting == 0 {
		return s.transition(ctx, id, state.Version, core.Waiting, "Every Mix Source Is Off", time.Time{})
	}
	if len(bare) > 0 {
		kinds = slices.DeleteFunc(slices.Clone(kinds), func(kind string) bool { return slices.Contains(bare, kind) })
		switch {
		case len(kinds) > 0:
		case ahead:
			return nil
		case blocked:
			return s.transition(ctx, id, state.Version, core.Waiting, unseen, time.Time{})
		case tight:
			return s.limited(ctx, id, state.Version, tomorrow(now), "Daily Limit Reached")
		default:
			return s.poll(ctx, id, state.Version, bareRetry, "Nothing to Make From Your Mix")
		}
	}
	// Kinds with a card already waiting go first, or last while Dream writes ahead; an unfinished
	// run keeps its kind first.
	has := func(kind string) bool {
		return slices.ContainsFunc(v.pending, func(c wire.Card) bool { return c.Kind == kind })
	}
	if ahead || len(kinds) == 0 || kinds[0] != v.run.Kind || !v.run.Continues(v.run.Kind) || s.Home(ctx, state, v.run.Kind) != provenance.ProviderRadiance {
		slices.SortStableFunc(kinds, func(x, y string) int {
			if ahead {
				return boolOrder(has(x)) - boolOrder(has(y))
			}
			return boolOrder(has(y)) - boolOrder(has(x))
		})
	}
	if len(kinds) == 0 {
		for _, kind := range []string{"image", "video"} {
			if state.Makes(s.Settings, kind) {
				return s.transition(ctx, id, state.Version, core.Waiting, "No "+core.KindTitle(kind)+" Model for Dream", time.Time{})
			}
		}
		return s.transition(ctx, id, state.Version, core.Waiting, "Both Daily Limits Are 0", time.Time{})
	}
	// Local models come first: the cloud makes a kind's cards while the GPUs are busy with people's
	// own work or all of Dream's, while Dream would wait for Studio to be idle, or where only cloud
	// models of the kind are chosen, and only while the provider's quota is under Stops Cloud At.
	held, resets := s.CloudHeld(ctx, state)
	where := func(kind string) provenance.Provider {
		if held || !state.CloudAllowed || !s.Runs(ctx, kind, provenance.ProviderCloud) {
			return s.Home(ctx, state, kind)
		}
		if !s.Runs(ctx, kind, provenance.ProviderRadiance) || v.othersBusy || ahead || !v.idleDue(s.Settings.Idle(), now).IsZero() {
			return provenance.ProviderCloud
		}
		return provenance.ProviderRadiance
	}
	r := &core.RadianceModels{Account: a, OthersBusy: v.othersBusy}
	kind, provider, selected, lean, err := s.chooseKind(ctx, v, kinds, where, held, resets, ahead, r, now)
	if err != nil || kind == "" || ahead && has(kind) && provider != provenance.ProviderCloud {
		return err
	}
	listed, cards := r.Listed, r.Cards
	// cloudModels are the kind's cloud models the person may use, which a card written for the
	// cloud keeps while the quota has room, and which a Radiance kind adds to its new ideas where
	// Taste leans to cloud results.
	var cloudModels []string
	if provider == provenance.ProviderRadiance && !held && state.CloudAllowed {
		cloudModels = slices.DeleteFunc(slices.Clone(s.ModelsFor(ctx, kind, provenance.ProviderCloud)), func(m string) bool { return !lean.Allows("model:" + m) })
	}
	extra := cloudModels
	if lean.Steering.TraitLean("cloud") <= 1 {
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
			return comparisonsFull || (kind == "video" && v.deck.Video.Comparisons >= core.VideoComparisonUnseen)
		}
		return kindFull(kind)
	}
	// A pending card too large for what today allows waits for tomorrow while smaller cards go ahead,
	// as does one on a provider not making the kind now.
	fits := func(c wire.Card) bool {
		return c.Kind == kind && !c.Rests(r.Resting) && c.Members <= allowance.Available() && !full(c.Source) &&
			(c.Provider == provider || c.Provider == provenance.ProviderCloud && len(cloudModels) > 0)
	}
	i := slices.IndexFunc(v.pending, fits)
	written := i >= 0
	// Only writing a card reads the LoRA catalogue.
	var catalogue map[string][]string
	readCatalogue := func() error {
		if provider != provenance.ProviderRadiance || catalogue != nil {
			return nil
		}
		read, err := s.learn.LoRACatalogue(ctx, a, state.Version, slices.DeleteFunc(slices.Clone(selected), func(m string) bool { return families[m] == "" }))
		if err != nil {
			return err
		}
		catalogue = map[string][]string{}
		for model, names := range read {
			catalogue[model] = slices.DeleteFunc(names, func(name string) bool { return !lean.Allows("lora:" + name) })
		}
		return nil
	}
	propose := func(before wire.Card) (wire.Card, error) {
		if err := readCatalogue(); err != nil {
			return wire.Card{}, err
		}
		available := allowance.Available()
		// A comparison loads only LoRA stacks Radiance has confirmed; one it hasn't is asked about once
		// its model is open.
		var confirmed func(model string, stack []string) bool
		if provider == provenance.ProviderRadiance {
			confirmed = func(model string, stack []string) bool {
				if s.Radiance.KeptLoRAFit(ctx, model, stack...) {
					return true
				}
				s.unjudged.Store(model, stack)
				return false
			}
		}
		return s.generate.Propose(ctx, a, state, kind, provider, selected, extra, cards, available, catalogue, families, confirmed,
			s.generate.Shapes(ctx, a, kind, provider, selected, cards), *lean, full, before)
	}
	// While nobody is here and a Radiance model writes, Dream writes a run before making it.
	if writer := s.localWriter(ctx, a); writer != "" && !ahead && provider == provenance.ProviderRadiance {
		written := 0
		for _, c := range v.pending {
			if fits(c) {
				written++
			}
		}
		// The run's model is chosen as it is written, so the one that needs the longest run decides.
		want := learn.ShortestRun
		for _, model := range selected {
			want = max(want, s.learn.RunLength(ctx, kind, model))
		}
		if s.writesRun(id, kind, written, min(want, allowance.Available()), now) {
			_, err := propose(wire.Card{})
			if err == nil {
				s.Signal(id)
				message := "Writing Ideas on " + s.writerName(ctx, a, writer)
				if mix, err := s.sessionMix(ctx, id, v.peopleJob); err != nil {
					return err
				} else if mix != "" {
					message += " · This Session: " + mix
				}
				return s.transition(ctx, id, state.Version, core.Waiting, message, time.Time{})
			}
			if !errors.Is(err, generate.ErrNothing) && !errors.Is(err, generate.ErrUnwritten) {
				return err
			}
			s.endPhase(id)
			if errors.Is(err, generate.ErrUnwritten) && written == 0 {
				return s.poll(ctx, id, state.Version, writerRetry, unwrittenStatus(err))
			}
		}
	}
	var pending wire.Card
	if i >= 0 {
		pending = v.pending[i]
		// More Like This, a series, a continuation or a remaster goes before a card written ahead, and
		// an animation in place of a clip written without a picture.
		if !slices.Contains([]string{"steer", "series", "extend", "remaster"}, pending.Source) {
			if first, err := propose(pending); err == nil {
				// The animation is made in the plain clip's place, not ahead of it.
				if first.Source == "animate" {
					if err := s.Withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
						return err
					}
				}
				pending = first
				written = false
			} else if !errors.Is(err, generate.ErrNothing) {
				return err
			}
		}
	} else {
		pending, err = propose(wire.Card{})
		if ahead && errors.Is(err, generate.ErrUnwritten) {
			return nil
		}
		if errors.Is(err, generate.ErrNothing) || errors.Is(err, generate.ErrUnwritten) {
			// With nothing else to make, a love or saved card needn't let the mix go ahead.
			if i := slices.IndexFunc(loves, fits); i >= 0 {
				pending, written, err = loves[i], true, nil
			}
		}
		if errors.Is(err, generate.ErrUnwritten) {
			return s.poll(ctx, id, state.Version, writerRetry, unwrittenStatus(err))
		}
		if errors.Is(err, generate.ErrNothing) {
			large := func(c wire.Card) bool { return c.Kind == kind && c.Members > allowance.Available() }
			return s.stepWithout(ctx, id, append(bare, kind), tight || errors.Is(err, generate.ErrTight) || slices.ContainsFunc(v.pending, large))
		}
		if err != nil {
			return err
		}
		if ahead && provider != provenance.ProviderCloud {
			var in wire.Inputs
			if json.Unmarshal(pending.Inputs, &in) == nil && in.Model != "" && s.Queue != nil {
				s.Queue.Preload(radiance.WithBackground(ctx), in.Model)
			}
			// The other kind may write ahead too.
			s.Signal(id)
			return nil
		}
	}
	// Taste may have learnt an avoidance since the card was written, or its writer may have failed and
	// left its source's prompt.
	if generate.Unwanted(pending, lean.Steering.Phrases()) {
		if err := s.Withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
			return err
		}
		if written {
			s.Signal(id)
			return nil
		}
		return s.poll(ctx, id, state.Version, writerRetry, "Writing New Ideas")
	}
	models := selected
	if pending.Provider != provider {
		models = cloudModels
	}
	if paced(pending) {
		what := "new takes of this idea"
		if pending.Source == "saved" {
			what = "a prompt from what you saved"
			made := generate.SavedModels{Models: models, Cards: cards, Families: families, Seconds: state.Work.VideoSeconds, LongClips: state.Effective.LongClips}
			if pending.Provider == provenance.ProviderRadiance {
				if err := readCatalogue(); err != nil {
					return err
				}
				made.Catalogue = catalogue
			}
			err = s.generate.WriteSaved(ctx, a, &pending, made, *lean)
		} else if pending.Kind == "image" {
			err = s.generate.WriteLovePrompts(ctx, a, &pending, models, lean.Steering)
		} else {
			err = s.generate.WriteLoveClip(ctx, a, &pending, models, cards, state.Work.VideoSeconds, state.Effective.LongClips, *lean)
		}
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(err, radiance.ErrRefused):
			return s.failCard(ctx, id, pending.ID, "The text model declined to write "+what)
		case errors.Is(err, radiance.ErrUnusable):
			return s.failCard(ctx, id, pending.ID, "The text model couldn't write usable "+what)
		case errors.Is(err, generate.ErrLooking):
			s.Signal(id)
			return nil
		case errors.Is(err, generate.ErrGone):
			// Nothing they could do would make it, so it leaves without a failure to dismiss.
			slog.Info("Dream has nothing to make of a saved item", "account", id, "card", pending.ID)
			if err := s.Withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
				return err
			}
			s.Signal(id)
			return nil
		case errors.Is(err, sql.ErrNoRows):
			return s.failCard(ctx, id, pending.ID, generate.ErrSource.Error())
		case err != nil:
			slog.Warn("Dream could not write a card, so asks again soon", "account", id, "card", pending.ID, "error", err)
			// Others go ahead of it until the writer is asked again, unless there were none.
			s.unwritten.Store(id, now.Add(writerRetry))
			if slices.ContainsFunc(loves, func(c wire.Card) bool { return c.ID == pending.ID }) {
				return s.poll(ctx, id, state.Version, writerRetry, unwrittenStatus(generate.Unwritten(err)))
			}
			s.Signal(id)
			return nil
		}
	}
	jobs, err := s.generate.MakeJobs(ctx, a, pending, models, families, cards, state.Work.VideoSeconds, *lean)
	// A card whose model isn't resident waits while people's work runs rather than failing.
	if errors.Is(err, generate.ErrLimits) && v.othersBusy && pending.Provider == provenance.ProviderRadiance {
		return s.poll(ctx, id, state.Version, yieldPoll, "Waiting for Other Work to Finish")
	}
	if errors.Is(err, generate.ErrLimits) || errors.Is(err, generate.ErrSource) {
		return s.failCard(ctx, id, pending.ID, err.Error())
	}
	if errors.Is(err, generate.ErrLoRAs) || errors.Is(err, generate.ErrSame) {
		if err := s.Withdraw(ctx, id, "pending", []int64{pending.ID}); err != nil {
			return err
		}
		s.Signal(id)
		return nil
	}
	if err != nil {
		return err
	}
	resident := map[string]bool{}
	for _, model := range listed {
		resident[model.ID] = model.State == "resident"
	}
	return s.admit(ctx, a, state.Version, pending, jobs, limitOf(kind), resident)
}

// bareRetry is how soon Dream looks again once its mix has nothing to make.
const bareRetry = 10 * time.Minute

// writerRetry is how soon Dream asks its idea writer again after it wrote no usable idea.
const writerRetry = time.Minute
