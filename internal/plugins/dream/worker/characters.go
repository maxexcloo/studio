package worker

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	"github.com/maxexcloo/studio/internal/plugins/dream/generate"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/wording"
)

const (
	// characterEvery is how long Dream waits between starting one character and the next, and
	// characterRest how long after failing to write one or to queue their pictures.
	characterEvery = 24 * time.Hour
	characterRest  = time.Hour
	// characterTries is on how many days Dream tries to make someone from Taste's old cast.
	characterTries = 3
	// characterAlike is how much of its wording a new appearance may share with a known one, and
	// shownTurnedDown how many turned-down characters the writer is told of.
	characterAlike  = .42
	shownTurnedDown = 40
	characterLikes  = 8
)

// characterLooks is how many pictures of a role Dream makes for a character: the first, and another
// where that has a plain fault.
const characterLooks = 2

// characterRoles are the pictures of the earliest stage a character lacks any of, but for those left
// out as each one made had a fault.
func characterRoles(c *characters.Character, faults map[string][]string) []string {
	var roles []string
	stage := 0
	for _, picture := range prompts.Cards.Usual() {
		if *c.Picture(picture.Role) != 0 || len(faults[picture.Role]) >= characterLooks || len(roles) > 0 && picture.Stage != stage {
			continue
		}
		roles, stage = append(roles, picture.Role), picture.Stage
	}
	return roles
}

// openCharacters are the account's character cards that wait, run or are ready, oldest first, and
// when Dream last started one.
func openCharacters(ctx context.Context, tx *sql.Tx, account int64) (cards []wire.Card, tried int64, err error) {
	rows, err := tx.QueryContext(ctx, deck.CardColumns+`WHERE c.account_id=? AND c.source='character' AND c.status IN ('pending','generating','ready')
		ORDER BY coalesce(c.inputs->>'$.character.tried',0),c.id LIMIT 50`, account)
	if err != nil {
		return nil, 0, err
	}
	if cards, err = deck.CollectCards(rows); err != nil {
		return nil, 0, err
	}
	if err = deck.EmbedMedia(ctx, tx, account, cards); err != nil {
		return nil, 0, err
	}
	return cards, tried, tx.QueryRowContext(ctx, `SELECT coalesce(max(inputs->>'$.character.tried'),0) FROM dream_cards
		WHERE account_id=? AND source='character'`, account).Scan(&tried)
}

// settleCharacter looks at the pictures of the account's character being made once none is under way,
// so nothing is made from a faulty one or shown with it, and puts one with all its pictures in the
// deck. One whose face or body had a fault each time is given up, as is one with pictures to make while
// Dream makes none here. It reports whether it did anything, after which the step is over, else the
// character to go on with, nil while a picture is under way or waits for its look.
func (s *Service) settleCharacter(ctx context.Context, a accounts.Account, state wire.AccountState, now time.Time) (settled bool, looked *wire.Card, err error) {
	var cards []wire.Card
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		cards, _, err = openCharacters(ctx, tx, a.ID)
		return err
	}); err != nil {
		return false, nil, err
	}
	i := slices.IndexFunc(cards, func(c wire.Card) bool { return c.Status == "generating" })
	if i < 0 || cards[i].Character == nil || underWay(cards[i]) {
		return false, nil, nil
	}
	c := cards[i]
	changed, again, err := s.quality.LookAtCharacter(ctx, a, c, now)
	if err != nil {
		return false, nil, err
	}
	if changed {
		s.Signal(a.ID)
		return true, nil, nil
	}
	if !again.IsZero() {
		s.Schedule(a.ID, again)
		return false, nil, nil
	}
	faults := faultsOf(c)
	if len(faults["face"]) >= characterLooks || len(faults["body"]) >= characterLooks {
		return true, nil, s.giveUpCharacter(ctx, a.ID, c.ID, now)
	}
	if slices.ContainsFunc(c.Jobs, func(j wire.CardJob) bool { return j.Status != "done" }) || len(characterRoles(c.Character, faults)) > 0 {
		if !state.Makes(s.Settings, "image") || !s.Runs(ctx, "image", provenance.ProviderRadiance) {
			return true, nil, s.giveUpCharacter(ctx, a.ID, c.ID, now)
		}
		return false, &c, nil
	}
	var ready bool
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='ready',error='',members=(SELECT count(DISTINCT label) FROM dream_jobs WHERE card_id=dream_cards.id AND active=1)
			WHERE id=? AND status='generating'`, c.ID)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		ready = n > 0
		return err
	}); err != nil {
		return false, nil, err
	}
	if ready {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: c.ID, Status: "ready"})
	}
	s.Signal(a.ID)
	return true, nil, nil
}

// sameJobs reports whether two reads of a card found the same jobs as far on.
func sameJobs(a, b wire.Card) bool {
	return slices.EqualFunc(a.Jobs, b.Jobs, func(x, y wire.CardJob) bool { return x.ID == y.ID && x.Status == y.Status })
}

// underWay reports whether a card has a job yet to end.
func underWay(c wire.Card) bool {
	return slices.ContainsFunc(c.Jobs, func(j wire.CardJob) bool {
		return slices.Contains([]string{"queued", "running", "cancelling"}, j.Status)
	})
}

// faultsOf is what was wrong with the pictures of a character set aside, by role.
func faultsOf(c wire.Card) map[string][]string {
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Character == nil {
		return nil
	}
	return in.Character.Faults
}

// characterStep takes the account's character card one step on: the next pictures of the one being
// made, else a new one a day after the last, those of Taste's old cast first, while nobody is here
// and none waits to be judged. It reports whether it did anything, after which the step is over.
func (s *Service) characterStep(ctx context.Context, a accounts.Account, v snapshot, now time.Time) (bool, error) {
	id, p := a.ID, v.state.Effective
	if s.Radiance == nil || s.Queue == nil || !s.Runs(ctx, "image", provenance.ProviderRadiance) {
		return false, nil
	}
	var cards []wire.Card
	var tried int64
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		cards, tried, err = openCharacters(ctx, tx, id)
		return err
	}); err != nil {
		return false, err
	}
	if rest, ok := s.characterRests.Load(id); ok && now.Before(rest.(time.Time)) {
		s.Schedule(id, rest.(time.Time))
		return false, nil
	}
	in := func(status string) int {
		return slices.IndexFunc(cards, func(c wire.Card) bool { return c.Status == status })
	}
	if i := in("generating"); i >= 0 {
		return s.continueCharacter(ctx, a, v, cards[i], now)
	}
	if !p.Characters || in("ready") >= 0 || !v.idleDue(s.Settings.Idle(), now).IsZero() || v.othersBusy ||
		v.allowance["image"].Available() < len(prompts.Cards.Usual()) {
		return false, nil
	}
	if limit := p.Unseen(s.Settings, "image"); limit > 0 && v.deck.Image.Ready >= limit {
		return false, nil
	}
	if due := time.UnixMilli(tried).Add(characterEvery); now.Before(due) {
		s.Schedule(id, due)
		return false, nil
	}
	if v.generating > 0 && v.generating >= s.Slots(ctx) {
		return false, nil
	}
	var c wire.Card
	var had wire.Inputs
	if i := in("pending"); i >= 0 {
		c = cards[i]
		_ = json.Unmarshal(c.Inputs, &had)
	}
	maker, err := s.characterMaker(ctx, a, v, had.Model, now)
	if err != nil || maker.model == "" {
		return false, err
	}
	if c.Character == nil || c.Character.Appearance == "" {
		made, err := s.newCharacter(ctx, a, c, maker)
		if err != nil {
			if ctx.Err() != nil {
				return false, ctx.Err()
			}
			// Someone the writer can't write lets the others go first.
			if c.ID != 0 && errors.Is(err, asking.ErrUnusable) {
				return true, s.giveUpCharacter(ctx, id, c.ID, now)
			}
			if !errors.Is(err, generate.ErrNothing) && !errors.Is(err, choosing.ErrNoModel) {
				slog.Warn("Dream could not write a character", "account", id, "error", err)
			}
			s.restCharacters(id, now)
			return false, nil
		}
		if made.ID == 0 {
			return true, nil
		}
		c = made
	}
	return s.makePictures(ctx, a, v.state.Version, c, maker, now)
}

// continueCharacter makes a character's next pictures once its last ones are done and looked at, or
// gives up on one a picture of which failed for good. A picture set aside whose next one fails for good
// is left out.
func (s *Service) continueCharacter(ctx context.Context, a accounts.Account, v snapshot, c wire.Card, now time.Time) (bool, error) {
	// A picture that ended since the look waits for its own, which its end wakes Dream for.
	if v.looked == nil || v.looked.ID != c.ID || !sameJobs(*v.looked, c) {
		return false, nil
	}
	faults := faultsOf(c)
	var failed []wire.CardJob
	for _, j := range c.Jobs {
		if j.Status != "done" {
			failed = append(failed, j)
		}
	}
	// A failed picture may run again (rerun) once today's allowance has room.
	if room := v.allowance["image"].Available(); len(failed) > 0 && room > 0 {
		if slices.ContainsFunc(failed, func(j wire.CardJob) bool {
			return j.Label == "face" || j.Label == "body" || len(faults[j.Label]) == 0
		}) {
			return true, s.giveUpCharacter(ctx, a.ID, c.ID, now)
		}
		return true, s.leaveOut(ctx, a.ID, c.ID, failed)
	} else if len(failed) > 0 || room < len(characterRoles(c.Character, faults)) {
		s.Schedule(a.ID, tomorrow(now))
		return false, nil
	}
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	maker, err := s.characterMaker(ctx, a, v, in.Model, now)
	if err != nil {
		return false, err
	}
	if maker.model == "" {
		s.Schedule(a.ID, now.Add(yieldPoll))
		return false, nil
	}
	return s.makePictures(ctx, a, v.state.Version, c, maker, now)
}

// leaveOut goes on without the pictures these jobs failed to make in place of a faulty one.
func (s *Service) leaveOut(ctx context.Context, account, card int64, failed []wire.CardJob) error {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		for _, j := range failed {
			if _, err := tx.ExecContext(ctx, "UPDATE dream_jobs SET active=0 WHERE job_id=?", j.ID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET inputs=json_insert(inputs,'$.character.faults.'||?||'[#]','Failed') WHERE id=? AND status='generating'", j.Label, card); err != nil {
				return err
			}
		}
		return nil
	})
	s.Signal(account)
	return err
}

// pictureMaker is the model that makes a character's pictures, "" while none can.
type pictureMaker struct {
	*core.RadianceModels
	lean  learn.Leaning
	model string
}

// characterMaker chooses the model for a character: the one named, which made their earlier
// pictures, else one that takes pictures, so each looks like the last: the account's image model,
// else that whose characters' pictures had a fault least often (quality.CharacterFaults), one already
// open first where several are as good.
func (s *Service) characterMaker(ctx context.Context, a accounts.Account, v snapshot, model string, now time.Time) (pictureMaker, error) {
	m := pictureMaker{RadianceModels: &core.RadianceModels{Account: a, OthersBusy: v.othersBusy}}
	models, err := m.Selectable(ctx, s.Service, "image", provenance.ProviderRadiance)
	if err != nil || len(models) == 0 {
		// The rest of the step says why Dream waits.
		return m, nil
	}
	if m.lean, err = s.learn.ReadLeaning(ctx, a.ID); err != nil {
		return m, err
	}
	resting, err := s.resting(ctx, a.ID, "image", now)
	if err != nil {
		return m, err
	}
	models = slices.DeleteFunc(models, func(id string) bool { return !m.lean.Allows("model:"+id) || !resting[id].IsZero() })
	if takers := slices.DeleteFunc(slices.Clone(models), func(id string) bool { return !m.Cards[id].Edit && m.Cards[id].References == 0 }); len(takers) > 0 {
		models = takers
	}
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return m, err
	}
	work, err := s.Store.Settings.ShownWork(ctx, a, v.state.Work)
	if err != nil {
		return m, err
	}
	versions, err := s.Store.Settings.UncensoredVersions(ctx, a)
	if err != nil {
		return m, err
	}
	work = work.For(prefs).Prefer(versions, func(_, model string) bool { return slices.Contains(models, model) })
	usual, models := characterModels(work, models, func(id string) string { return m.Cards[id].Speed })
	switch {
	case len(models) == 0:
	case slices.Contains(models, model):
		m.model = model
	case slices.Contains(models, usual):
		m.model = usual
	default:
		faults, err := s.quality.CharacterFaults(ctx)
		if err != nil {
			return m, err
		}
		resident := m.Resident()
		m.model = slices.MinFunc(models, func(a, b string) int {
			return cmp.Or(cmp.Compare(faults(a), faults(b)), boolOrder(resident[b])-boolOrder(resident[a]))
		})
	}
	return m, nil
}

// characterModels is the model the account chose for its images, where it can make a character, and
// else those to choose between: its chosen class's, or every one where it chose neither, as how fast a
// model is says nothing of how well it draws a character.
func characterModels(work settings.WorkDefaults, models []string, speed func(string) string) (chosen string, among []string) {
	chosen = work.ImageModel
	if settings.IsSpeed(chosen) {
		class := slices.DeleteFunc(slices.Clone(models), func(id string) bool { return speed(id) != chosen })
		if chosen = work.OfSpeed("image", chosen); !slices.Contains(models, chosen) && len(class) > 0 {
			return "", class
		}
	}
	return chosen, models
}

// newCharacter writes a card's character: the person its words describe, or without a card someone
// made up, whose card it adds. It answers no card after withdrawing one whose words describe
// someone under 18.
func (s *Service) newCharacter(ctx context.Context, a accounts.Account, c wire.Card, m pictureMaker) (wire.Card, error) {
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Character == nil {
		in.Character = &wire.CharacterInput{}
	}
	if young, _ := safety.Ages(in.Character.Words); young {
		err := s.Withdraw(ctx, a.ID, "pending", []int64{c.ID})
		s.Signal(a.ID)
		return wire.Card{}, err
	}
	written, err := s.writeCharacter(ctx, a, in.Character.Words, m)
	if err != nil {
		return wire.Card{}, err
	}
	in.Character.Name, in.Character.Appearance, in.Title, in.Model = written.Name, written.Appearance, written.Name, m.model
	raw, err := json.Marshal(in)
	if err != nil {
		return wire.Card{}, err
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if c.ID != 0 {
			return tx.QueryRowContext(ctx, "UPDATE dream_cards SET prompt=?,inputs=? WHERE id=? AND status='pending' RETURNING id", written.Appearance, string(raw), c.ID).Scan(&c.ID)
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,provider,inputs)
			VALUES (?,'set',?,'character','image','pending',?,'Someone new for you',?,'radiance',?) RETURNING id`,
			a.ID, len(prompts.Cards.Usual()), written.Appearance, time.Now().UnixMilli(), string(raw)).Scan(&c.ID)
	})
	c.Source, c.Inputs = "character", raw
	c.Character = wire.CharacterOf(c)
	return c, err
}

// makePictures queues the next of a character's pictures and marks the card generating.
func (s *Service) makePictures(ctx context.Context, a accounts.Account, version int64, c wire.Card, m pictureMaker, now time.Time) (bool, error) {
	id, roles := a.ID, characterRoles(c.Character, faultsOf(c))
	set, err := s.generate.CardSet(ctx, id, c.ID)
	if err != nil {
		return false, err
	}
	batch := make([]jobs.Job, len(roles))
	for i, role := range roles {
		job, _ := jobrequest.CharacterPicture(*c.Character, role, 0, provenance.ProviderRadiance, m.model, m.Cards[m.model])
		job.SetID, job.SetTitle, job.ResultTitle, job.Origin = &set, c.Character.Name, c.Character.Name, "dream"
		batch[i] = job
	}
	resident := m.Resident()
	err = s.Queue.AdmitBatch(ctx, a, batch, func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil {
			return err
		}
		if state.Stopped() || state.Version != version {
			return core.ErrConflict
		}
		if err := yields(ctx, tx, provenance.ProviderRadiance, jobs, resident); err != nil {
			return err
		}
		allowed, err := s.Allowance(ctx, tx, id, state.Effective, "image", now)
		if err != nil {
			return err
		}
		if allowed.Available() < len(jobs) {
			return core.ErrQuota
		}
		err = tx.QueryRowContext(ctx, `UPDATE dream_cards SET inputs=json_set(inputs,'$.model',?,'$.character.tried',iif(status='pending',?,inputs->>'$.character.tried')),
			status='generating' WHERE id=? AND status IN ('pending','generating') RETURNING id`, m.model, now.UnixMilli(), c.ID).Scan(new(int64))
		if errors.Is(err, sql.ErrNoRows) {
			return core.ErrConflict
		}
		for i, job := range jobs {
			if err == nil {
				_, err = tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,label) VALUES (?,?,?)", c.ID, job.ID, roles[i])
			}
		}
		return err
	})
	switch {
	case err == nil:
		s.Signal(id)
		return true, s.tellGenerating(ctx, id, c.ID)
	case ctx.Err() != nil:
		return false, ctx.Err()
	case errors.Is(err, core.ErrConflict):
		s.Signal(id)
		return true, nil
	case errors.Is(err, errPeopleBusy):
		s.Schedule(id, now.Add(yieldPoll))
		return false, nil
	case errors.Is(err, core.ErrQuota):
		s.Schedule(id, tomorrow(now))
		return false, nil
	case errors.Is(err, safety.ErrRefused), errors.Is(err, radiance.ErrRefused):
		return true, s.withdrawCharacter(ctx, id, c.ID)
	}
	slog.Warn("Dream could not make a character's pictures", "account", id, "card", c.ID, "error", err)
	if admissionRefused(err) {
		return true, s.giveUpCharacter(ctx, id, c.ID, now)
	}
	s.restCharacters(id, now)
	return false, nil
}

func (s *Service) restCharacters(account int64, now time.Time) {
	s.characterRests.Store(account, now.Add(characterRest))
	s.Schedule(account, now.Add(characterRest))
}

// giveUpCharacter drops a character Dream couldn't make, but someone from Taste's old cast waits for
// another day, with the pictures they have and the rest to try anew, until characterTries. One a
// picture of which runs again since the step read its failure (rerun) is kept, for that picture's
// end to settle.
func (s *Service) giveUpCharacter(ctx context.Context, account, id int64, now time.Time) error {
	var status string
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE dream_jobs SET active=0 WHERE card_id=? AND job_id IN (SELECT id FROM jobs WHERE status IN ('failed','cancelled'))", id); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET attempts=attempts+1,inputs=json_remove(json_set(inputs,'$.character.tried',?),'$.character.faults'),
			status=iif(coalesce(inputs->>'$.character.words','')!='' AND attempts+1<?,'pending','withdrawn')
			WHERE id=? AND status IN ('pending','generating') AND NOT EXISTS (SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
				WHERE d.card_id=dream_cards.id AND d.active=1 AND j.status IN ('queued','running','cancelling')) RETURNING status`, now.UnixMilli(), characterTries, id).Scan(&status)
	}); errors.Is(err, sql.ErrNoRows) {
		s.Signal(account)
		return nil
	} else if err != nil {
		return err
	}
	s.characterPlaced(ctx, account, id, status)
	return nil
}

// withdrawCharacter drops an unjudged character for good.
func (s *Service) withdrawCharacter(ctx context.Context, account, id int64) error {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='withdrawn' WHERE id=? AND status IN ('pending','generating')", id)
		return err
	}); err != nil {
		return err
	}
	s.characterPlaced(ctx, account, id, "withdrawn")
	return nil
}

func (s *Service) characterPlaced(ctx context.Context, account, id int64, status string) {
	plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: status})
	if status == "withdrawn" {
		s.review.DiscardWithdrawn(ctx, account)
	}
	s.Signal(account)
}

// decade finds an adult's age given as a decade, such as "in her early thirties" or "late 40s".
var decade = regexp.MustCompile(`(?i)\b(?:in (?:his|her|their)|early|mid|late)[- ]+(?:(?:early|mid|late)[- ]+)?(?:twenties|thirties|forties|fifties|sixties|seventies|eighties|[2-9]0'?s)\b`)

// adult reports whether an appearance states an adult's age and nothing that reads as younger.
func adult(appearance string) bool {
	under18, stated := safety.Ages(appearance)
	return !under18 && (stated || decade.MatchString(appearance))
}

type writtenCharacter struct{ Name, Appearance string }

// writeCharacter names a character and writes their appearance on a local text model, from words
// about them or, without any, as someone new inside what the account likes. Each is an adult,
// unlike the characters it saved and turned down.
func (s *Service) writeCharacter(ctx context.Context, a accounts.Account, words string, m pictureMaker) (writtenCharacter, error) {
	var none writtenCharacter
	if s.Assistant == nil {
		return none, choosing.ErrNoModel
	}
	saved, err := s.Store.Characters.All(ctx, a.ID)
	if err != nil {
		return none, err
	}
	known := saved
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT inputs->>'$.character.name',prompt FROM dream_cards WHERE account_id=? AND source='character' AND status='decided'
			AND decided_by='you' AND inputs->'$.character.saved' IS NULL ORDER BY decided_at DESC LIMIT ?`, a.ID, shownTurnedDown)
		if err != nil {
			return err
		}
		declined, err := database.Collect(rows, func(rows *sql.Rows) (c characters.Character, err error) { return c, rows.Scan(&c.Name, &c.Appearance) })
		known = slices.Concat(known, declined)
		return err
	}); err != nil {
		return none, err
	}
	system := []string{prompts.WriteCharacter, `They are always an adult: "appearance" states their age in years.`, prompts.AmericanEnglish, prompts.Content(a.Access.Features["uncensoredModels"])}
	var user []string
	if words != "" {
		user = append(user, "Words: "+words)
	} else {
		liked, err := s.Taste().Inspiration(ctx, m.lean.Facts, a.ID, "dream")
		if err != nil {
			return none, err
		}
		// Dream suggests nobody until it knows something of what they like.
		if len(liked) == 0 {
			return none, generate.ErrNothing
		}
		rng := rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
		rng.Shuffle(len(liked), func(i, j int) { liked[i], liked[j] = liked[j], liked[i] })
		system = append(system, "Nobody describes them to you: make up someone new, whom the person would like to see again and again, inside what their taste and liked prompts say of people, and copy nobody from a prompt.")
		user = append(user, "Taste profile:\n- "+strings.Join(m.lean.Steering.Sampled(rng, plugin.SampledTaste).Lines(), "\n- "), "Liked prompts:")
		for _, l := range liked[:min(len(liked), characterLikes)] {
			user = append(user, "- "+wording.Line(l.Prompt, writer.LikeCharacters))
		}
	}
	if len(known) > 0 {
		user = append(user, "People they already have or turned down; make this one clearly different, with another name:")
		for _, line := range projects.Describe(known) {
			user = append(user, "- "+wording.Line(line, writer.IdeaCharacters))
		}
	}
	never := m.lean.Steering.Phrases()
	user = append(user, taste.Never(never))
	ctx, cancel := context.WithTimeout(ctx, writer.WriterWait)
	defer cancel()
	messages := []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: prompts.Lines(user...)}}
	reply := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.localReply(ctx, a, m.Listed, messages)
	}
	return asking.Write(asking.WithJob(ctx, "dream"), messages, reply, func(c *writtenCharacter) string {
		c.Name, c.Appearance = wording.Line(c.Name, 80), wording.Line(c.Appearance, 1000)
		switch {
		case c.Name == "" || c.Appearance == "":
			return `Your reply needs a "name" and an "appearance".`
		case !adult(c.Appearance):
			return `State an adult's age in years in "appearance", and nothing that reads as younger than 18.`
		case slices.ContainsFunc(known, func(k characters.Character) bool { return strings.EqualFold(k.Name, c.Name) }):
			return "They already have or turned down someone named " + c.Name + "; choose another name."
		}
		if i := slices.IndexFunc(never, func(phrase string) bool { return core.Excluded(c.Appearance, []string{phrase}) }); i >= 0 {
			return `Your appearance includes "` + never[i] + `", which their taste says never to include.`
		}
		// Someone from Taste's old cast is kept, whoever they are like.
		if words == "" && slices.ContainsFunc(known, func(k characters.Character) bool {
			return wording.Overlap(k.Appearance, c.Appearance, "") >= characterAlike
		}) {
			return "They are too like someone they already have or turned down; make up someone clearly different."
		}
		return ""
	})
}

// localReply answers with a Radiance text model alone, but for the fallback of a preset that chose it.
func (s *Service) localReply(ctx context.Context, a accounts.Account, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	ctx = s.writer.Writing(ctx, a)
	model, ok := s.Assistant.Local(ctx, models, "", false)
	if !ok {
		return "", choosing.ErrNoModel
	}
	return s.Assistant.AsPreset(ctx, model, messages, func(ctx context.Context) (string, error) {
		reply, err := asking.Ask(asking.FitTo(ctx, models, model), s.Radiance, model, messages, nil, nil)
		return radiance.WithoutThinking(reply.Content), err
	})
}
