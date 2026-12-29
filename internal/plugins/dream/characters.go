package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// A character card (source "character") suggests a whole character: a name, an appearance and the
// pictures the character wizard makes, each its own job, labelled by role. The card alone holds them
// until it is liked or accepted, which saves them to Characters.
type characterInput struct {
	Name       string `json:"name,omitempty"`
	Appearance string `json:"appearance,omitempty"`
	// Words describe someone from Taste's old cast, whom the name and appearance are written from.
	Words string `json:"words,omitempty"`
	// Tried is when Dream last started making them.
	Tried int64 `json:"tried,omitempty"`
	// Saved is the character as the card's verdict saved them, for its undo.
	Saved *store.Character `json:"saved,omitempty"`
}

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

// characterOf is whom a character card holds, with the pictures made so far, or nil for another card.
func characterOf(c card) *store.Character {
	if c.Source != "character" {
		return nil
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Character == nil {
		return nil
	}
	out := store.Character{Name: in.Character.Name, Appearance: in.Character.Appearance}
	if in.Character.Saved != nil {
		out.ID = in.Character.Saved.ID
	}
	for _, job := range c.Jobs {
		if picture := out.Picture(job.Label); picture != nil && len(job.Media) > 0 {
			*picture = job.Media[0].ID
		}
	}
	return &out
}

// characterRoles are the pictures of the earliest stage a character lacks any of.
func characterRoles(c *store.Character) []string {
	var roles []string
	stage := 0
	for _, picture := range prompts.Cards.Cards {
		if *c.Picture(picture.Role) != 0 || len(roles) > 0 && picture.Stage != stage {
			continue
		}
		roles, stage = append(roles, picture.Role), picture.Stage
	}
	return roles
}

// openCharacters are the account's character cards that wait, run or are ready, oldest first, and
// when Dream last started one.
func openCharacters(ctx context.Context, tx *sql.Tx, account int64) (cards []card, tried int64, err error) {
	rows, err := tx.QueryContext(ctx, cardColumns+`WHERE c.account_id=? AND c.source='character' AND c.status IN ('pending','generating','ready')
		ORDER BY coalesce(c.inputs->>'$.character.tried',0),c.id LIMIT 50`, account)
	if err != nil {
		return nil, 0, err
	}
	if cards, err = collectCards(rows); err != nil {
		return nil, 0, err
	}
	if err = embedMedia(ctx, tx, account, cards); err != nil {
		return nil, 0, err
	}
	return cards, tried, tx.QueryRowContext(ctx, `SELECT coalesce(max(inputs->>'$.character.tried'),0) FROM dream_cards
		WHERE account_id=? AND source='character'`, account).Scan(&tried)
}

// characterStep takes the account's character card one step on: the next pictures of the one being
// made, else a new one a day after the last, those of Taste's old cast first, while nobody is here
// and none waits to be judged. It reports whether it did anything, after which the step is over.
func (s *service) characterStep(ctx context.Context, a store.Account, v snapshot, now time.Time) (bool, error) {
	id, p := a.ID, v.state.Effective
	if s.Radiance == nil || s.Queue == nil || !s.runs(ctx, "image", store.ProviderRadiance) {
		return false, nil
	}
	var cards []card
	var tried int64
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		cards, tried, err = openCharacters(ctx, tx, id)
		return err
	}); err != nil {
		return false, err
	}
	if rest, ok := s.characterRests.Load(id); ok && now.Before(rest.(time.Time)) {
		s.schedule(id, rest.(time.Time))
		return false, nil
	}
	in := func(status string) int {
		return slices.IndexFunc(cards, func(c card) bool { return c.Status == status })
	}
	if i := in("generating"); i >= 0 {
		return s.continueCharacter(ctx, a, v, cards[i], now)
	}
	if !p.Characters || in("ready") >= 0 || !v.idleDue(s.settings.idle(), now).IsZero() || v.othersBusy ||
		v.allowance["image"].available() < len(prompts.Cards.Cards) {
		return false, nil
	}
	if limit := p.unseen(s.settings, "image"); limit > 0 && v.deck.Image.Ready >= limit {
		return false, nil
	}
	if due := time.UnixMilli(tried).Add(characterEvery); now.Before(due) {
		s.schedule(id, due)
		return false, nil
	}
	if v.generating > 0 && v.generating >= s.slots(ctx) {
		return false, nil
	}
	var c card
	var had inputs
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
			if c.ID != 0 && errors.Is(err, radiance.ErrUnusable) {
				return true, s.giveUpCharacter(ctx, id, c.ID, now)
			}
			if !errors.Is(err, errNothing) && !errors.Is(err, radiance.ErrNoModel) {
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

// continueCharacter makes a character's next pictures once its last ones are done, or gives up on
// one a picture of which failed for good.
func (s *service) continueCharacter(ctx context.Context, a store.Account, v snapshot, c card, now time.Time) (bool, error) {
	if slices.ContainsFunc(c.Jobs, func(j cardJob) bool { return slices.Contains([]string{"queued", "running", "cancelling"}, j.Status) }) {
		return false, nil
	}
	failed := slices.ContainsFunc(c.Jobs, func(j cardJob) bool { return j.Status != "done" })
	// A failed picture may run again (rerun) once today's allowance has room.
	if room := v.allowance["image"].available(); failed && room > 0 {
		return true, s.giveUpCharacter(ctx, a.ID, c.ID, now)
	} else if failed || room < len(characterRoles(c.Character)) {
		s.schedule(a.ID, tomorrow(now))
		return false, nil
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	maker, err := s.characterMaker(ctx, a, v, in.Model, now)
	if err != nil {
		return false, err
	}
	if maker.model == "" {
		s.schedule(a.ID, now.Add(yieldPoll))
		return false, nil
	}
	return s.makePictures(ctx, a, v.state.Version, c, maker, now)
}

// pictureMaker is the model that makes a character's pictures, "" while none can.
type pictureMaker struct {
	*radianceModels
	lean  leaning
	model string
}

// characterMaker chooses the model for a character: the one named, which made their earlier
// pictures, else one that takes pictures, so each looks like the last: the account's image model
// or one already open first.
func (s *service) characterMaker(ctx context.Context, a store.Account, v snapshot, model string, now time.Time) (pictureMaker, error) {
	m := pictureMaker{radianceModels: &radianceModels{account: a, othersBusy: v.othersBusy}}
	models, err := m.selectable(ctx, s, "image", store.ProviderRadiance)
	if err != nil || len(models) == 0 {
		// The rest of the step says why Dream waits.
		return m, nil
	}
	if m.lean, err = s.readLeaning(ctx, a.ID); err != nil {
		return m, err
	}
	resting, err := s.resting(ctx, a.ID, "image", now)
	if err != nil {
		return m, err
	}
	models = slices.DeleteFunc(models, func(id string) bool { return !m.lean.allows("model:"+id) || !resting[id].IsZero() })
	if takers := slices.DeleteFunc(slices.Clone(models), func(id string) bool { return !m.cards[id].Edit && m.cards[id].References == 0 }); len(takers) > 0 {
		models = takers
	}
	prefs, err := s.Store.Preferences(ctx, a.ID)
	if err != nil {
		return m, err
	}
	work, err := s.Store.ShownWork(ctx, a, v.state.work)
	if err != nil {
		return m, err
	}
	versions, err := s.Store.UncensoredVersions(ctx, a)
	if err != nil {
		return m, err
	}
	work = work.For(prefs).Prefer(versions, func(_, model string) bool { return slices.Contains(models, model) })
	usual := cmp.Or(work.ImageModel, store.SpeedFast)
	if store.IsSpeed(usual) {
		class := slices.DeleteFunc(slices.Clone(models), func(id string) bool { return m.cards[id].Speed != usual })
		if usual = work.OfSpeed("image", usual); !slices.Contains(models, usual) && len(class) > 0 {
			usual, models = "", class
		}
	}
	open := slices.IndexFunc(models, func(id string) bool { return m.resident()[id] })
	switch {
	case len(models) == 0:
	case slices.Contains(models, model):
		m.model = model
	case slices.Contains(models, usual):
		m.model = usual
	default:
		m.model = models[max(open, 0)]
	}
	return m, nil
}

func (r *radianceModels) resident() map[string]bool {
	out := map[string]bool{}
	for _, model := range r.listed {
		out[model.ID] = model.State == "resident"
	}
	return out
}

// newCharacter writes a card's character: the person its words describe, or without a card someone
// made up, whose card it adds. It answers no card after withdrawing one whose words describe
// someone under 18.
func (s *service) newCharacter(ctx context.Context, a store.Account, c card, m pictureMaker) (card, error) {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Character == nil {
		in.Character = &characterInput{}
	}
	if young, _ := safety.Ages(in.Character.Words); young {
		err := s.withdraw(ctx, a.ID, "pending", []int64{c.ID})
		s.signal(a.ID)
		return card{}, err
	}
	written, err := s.writeCharacter(ctx, a, in.Character.Words, m)
	if err != nil {
		return card{}, err
	}
	in.Character.Name, in.Character.Appearance, in.Title, in.Model = written.Name, written.Appearance, written.Name, m.model
	raw, err := json.Marshal(in)
	if err != nil {
		return card{}, err
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		if c.ID != 0 {
			return tx.QueryRowContext(ctx, "UPDATE dream_cards SET prompt=?,inputs=? WHERE id=? AND status='pending' RETURNING id", written.Appearance, string(raw), c.ID).Scan(&c.ID)
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,provider,inputs)
			VALUES (?,'set',?,'character','image','pending',?,'Someone new for you',?,'radiance',?) RETURNING id`,
			a.ID, len(prompts.Cards.Cards), written.Appearance, time.Now().UnixMilli(), string(raw)).Scan(&c.ID)
	})
	c.Source, c.Inputs = "character", raw
	c.Character = characterOf(c)
	return c, err
}

// makePictures queues the next of a character's pictures and marks the card generating, or ready
// once it has them all.
func (s *service) makePictures(ctx context.Context, a store.Account, version int64, c card, m pictureMaker, now time.Time) (bool, error) {
	id, roles := a.ID, characterRoles(c.Character)
	set, err := s.cardSet(ctx, id, c.ID)
	if err != nil {
		return false, err
	}
	jobs := make([]store.Job, len(roles))
	for i, role := range roles {
		job, _ := queue.CharacterPicture(*c.Character, role, 0, store.ProviderRadiance, m.model, m.cards[m.model])
		job.SetID, job.SetTitle, job.ResultTitle, job.Origin = &set, c.Character.Name, c.Character.Name, "dream"
		jobs[i] = job
	}
	resident := m.resident()
	err = s.Queue.AdmitBatch(ctx, a, jobs, func(ctx context.Context, tx *sql.Tx, jobs []store.Job) error {
		state, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if state.stopped() || state.Version != version {
			return errConflict
		}
		if err := yields(ctx, tx, store.ProviderRadiance, jobs, resident); err != nil {
			return err
		}
		allowed, err := s.allowance(ctx, tx, id, state.Effective, "image", now)
		if err != nil {
			return err
		}
		if allowed.available() < len(jobs) {
			return errQuota
		}
		err = tx.QueryRowContext(ctx, `UPDATE dream_cards SET inputs=json_set(inputs,'$.model',?,'$.character.tried',iif(status='pending',?,inputs->>'$.character.tried')),
			status='generating' WHERE id=? AND status IN ('pending','generating') RETURNING id`, m.model, now.UnixMilli(), c.ID).Scan(new(int64))
		if errors.Is(err, sql.ErrNoRows) {
			return errConflict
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
		plugin.DreamCardChanged.Publish(s.Publish, id, plugin.DreamCard{ID: c.ID, Status: "generating"})
		s.signal(id)
		return true, nil
	case ctx.Err() != nil:
		return false, ctx.Err()
	case errors.Is(err, errConflict):
		s.signal(id)
		return true, nil
	case errors.Is(err, errPeopleBusy):
		s.schedule(id, now.Add(yieldPoll))
		return false, nil
	case errors.Is(err, errQuota):
		s.schedule(id, tomorrow(now))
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

func (s *service) restCharacters(account int64, now time.Time) {
	s.characterRests.Store(account, now.Add(characterRest))
	s.schedule(account, now.Add(characterRest))
}

// giveUpCharacter drops a character Dream couldn't make, but someone from Taste's old cast waits for
// another day, with the pictures they have, until characterTries.
func (s *service) giveUpCharacter(ctx context.Context, account, id int64, now time.Time) error {
	var status string
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE dream_jobs SET active=0 WHERE card_id=? AND job_id IN (SELECT id FROM jobs WHERE status IN ('failed','cancelled'))", id); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `UPDATE dream_cards SET attempts=attempts+1,inputs=json_set(inputs,'$.character.tried',?),
			status=iif(coalesce(inputs->>'$.character.words','')!='' AND attempts+1<?,'pending','withdrawn')
			WHERE id=? AND status IN ('pending','generating') RETURNING status`, now.UnixMilli(), characterTries, id).Scan(&status)
	}); err != nil {
		return err
	}
	s.characterPlaced(ctx, account, id, status)
	return nil
}

// withdrawCharacter drops an unjudged character for good.
func (s *service) withdrawCharacter(ctx context.Context, account, id int64) error {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='withdrawn' WHERE id=? AND status IN ('pending','generating')", id)
		return err
	}); err != nil {
		return err
	}
	s.characterPlaced(ctx, account, id, "withdrawn")
	return nil
}

func (s *service) characterPlaced(ctx context.Context, account, id int64, status string) {
	plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: status})
	if status == "withdrawn" {
		s.discardWithdrawn(ctx, account)
	}
	s.signal(account)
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
func (s *service) writeCharacter(ctx context.Context, a store.Account, words string, m pictureMaker) (writtenCharacter, error) {
	var none writtenCharacter
	if s.Assistant == nil {
		return none, radiance.ErrNoModel
	}
	saved, err := s.Store.Characters(ctx, a.ID)
	if err != nil {
		return none, err
	}
	known := saved
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT inputs->>'$.character.name',prompt FROM dream_cards WHERE account_id=? AND source='character' AND status='decided'
			AND inputs->'$.character.saved' IS NULL ORDER BY decided_at DESC LIMIT ?`, a.ID, shownTurnedDown)
		if err != nil {
			return err
		}
		declined, err := store.Collect(rows, func(rows *sql.Rows) (c store.Character, err error) { return c, rows.Scan(&c.Name, &c.Appearance) })
		known = slices.Concat(known, declined)
		return err
	}); err != nil {
		return none, err
	}
	system := []string{prompts.WriteCharacter, `They are always an adult: state their age in years in "appearance", such as "34 years old".`, prompts.AmericanEnglish, prompts.Content(a.Access.Features["uncensoredModels"])}
	var user []string
	if words != "" {
		user = append(user, "Words: "+words)
	} else {
		liked, err := s.Taste().Inspiration(ctx, m.lean.facts, a.ID, "dream")
		if err != nil {
			return none, err
		}
		// Dream suggests nobody until it knows something of what they like.
		if len(liked) == 0 {
			return none, errNothing
		}
		rng := rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
		rng.Shuffle(len(liked), func(i, j int) { liked[i], liked[j] = liked[j], liked[i] })
		system = append(system, "Nobody describes them to you: make up someone new, whom the person would like to see again and again, inside what their taste and liked prompts say of people. Vary age, heritage, build, face, hair and dress, and never copy anyone from a prompt.")
		user = append(user, "Taste profile:\n- "+strings.Join(m.lean.steering.Sampled(rng, plugin.SampledTaste).Lines(), "\n- "), "Liked prompts:")
		for _, l := range liked[:min(len(liked), characterLikes)] {
			user = append(user, "- "+radiance.Line(l.Prompt, likeCharacters))
		}
	}
	if len(known) > 0 {
		user = append(user, "People they already have or turned down; make this one clearly different, with another name:")
		for _, line := range describe(known) {
			user = append(user, "- "+radiance.Line(line, ideaCharacters))
		}
	}
	never := m.lean.steering.Phrases()
	user = append(user, prompts.Never(never))
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	messages := []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: prompts.Lines(user...)}}
	reply := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.localReply(ctx, a, m.listed, messages)
	}
	return radiance.Write(radiance.WithJob(ctx, "dream"), messages, reply, func(c *writtenCharacter) string {
		c.Name, c.Appearance = radiance.Line(c.Name, 80), radiance.Line(c.Appearance, 1000)
		switch {
		case c.Name == "" || c.Appearance == "":
			return `Your reply needs a "name" and an "appearance".`
		case !adult(c.Appearance):
			return `State an adult's age in years in "appearance", and nothing that reads as younger than 18.`
		case slices.ContainsFunc(known, func(k store.Character) bool { return strings.EqualFold(k.Name, c.Name) }):
			return "They already have or turned down someone named " + c.Name + "; choose another name."
		}
		if i := slices.IndexFunc(never, func(phrase string) bool { return excluded(c.Appearance, []string{phrase}) }); i >= 0 {
			return `Your appearance includes "` + never[i] + `", which their taste says never to include.`
		}
		// Someone from Taste's old cast is kept, whoever they are like.
		if words == "" && slices.ContainsFunc(known, func(k store.Character) bool { return prompts.Overlap(k.Appearance, c.Appearance, "") >= characterAlike }) {
			return "They are too like someone they already have or turned down; make up someone clearly different."
		}
		return ""
	})
}

// localReply answers with a Radiance text model alone, but for the fallback of a preset that chose it.
func (s *service) localReply(ctx context.Context, a store.Account, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	ctx = s.writing(ctx, a)
	model, ok := s.Assistant.Local(ctx, models, "", false)
	if !ok {
		return "", radiance.ErrNoModel
	}
	return s.Assistant.AsPreset(ctx, model, messages, func(ctx context.Context) (string, error) {
		reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, model), model, messages, nil, nil)
		return radiance.WithoutThinking(reply.Content), err
	})
}

// decideCharacter records a character card's verdict: a like or an accept saves them, with the
// pictures the card holds, unless characterId names the one the person saved from it themselves,
// and a dislike drops them. An accept teaches Taste as a like does, from their appearance rather
// than from their pictures, whose studio prompts say nothing of taste.
func (s *service) decideCharacter(ctx context.Context, tx *sql.Tx, account int64, c cardRow, ids []int64, vote feedback) (decision, error) {
	var out decision
	choices, err := vote.choose(ids)
	if err != nil {
		return out, err
	}
	if !slices.Contains([]string{"keep", "like", "dislike", "members"}, vote.Action) {
		return out, errVerdict
	}
	chose := func(verdict string) bool {
		return slices.ContainsFunc(ids, func(id int64) bool { return choices[id].verdict == verdict })
	}
	kept := vote.Action == "like" || vote.Action == "keep" || chose("like") || chose("keep")
	if vote.CharacterID != 0 && !kept {
		return out, errVerdict
	}
	cards, err := readCardsByID(ctx, tx, account, []int64{c.ID})
	if err == nil {
		err = embedMedia(ctx, tx, account, cards)
	}
	if err != nil {
		return out, err
	}
	var in inputs
	if err := json.Unmarshal(cards[0].Inputs, &in); err != nil {
		return out, err
	}
	choice, appearance := "pass", cards[0].Character.Appearance
	if kept {
		choice, out.kept = "keep", ids
		saved := *cards[0].Character
		if vote.CharacterID != 0 {
			mine, err := store.CharactersByID(ctx, tx, account, []int64{vote.CharacterID})
			if err != nil {
				return out, err
			}
			if len(mine) == 0 {
				return out, sql.ErrNoRows
			}
			saved = mine[0]
		} else {
			// A name someone has already gains a number.
			saved.ID = 0
			name := saved.Name
			for n := 2; ; n++ {
				added, err := store.PutCharacter(ctx, tx, account, saved)
				if err == nil {
					saved = added
					break
				}
				if !errors.Is(err, store.ErrCharacterName) {
					return out, err
				}
				saved.Name = fmt.Sprintf("%s %d", name, n)
			}
			out.character = &saved
		}
		in.Character.Saved, appearance = &saved, saved.Appearance
	}
	for _, media := range ids {
		if err := setMember(ctx, tx, account, c.ID, media, choice, "", false); err != nil {
			return out, err
		}
	}
	reason := cmp.Or(vote.Reason, map[bool]string{false: "skip"}[kept])
	if c.teaches && (kept || disliking(reason)) {
		if err := s.Taste().Judged(ctx, tx, account, characterTaught(c.ID), appearance, kept); err != nil {
			return out, err
		}
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return out, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_cards SET status='decided',verdict=?,decided_at=?,pass_reason=?,inputs=?,decided_by='you',undone_at=NULL WHERE id=?`,
		vote.Action, time.Now().UnixMilli(), reason, string(raw), c.ID)
	return out, err
}

// characterTaught names what a character card taught Taste, as what a card's pass taught is named.
func characterTaught(card int64) string { return fmt.Sprintf("dream:%d", card) }

// unsaveCharacter takes back what a character card's verdict did: the character it saved goes from
// Characters, returning their ID, and is refused where they have changed since.
func (s *service) unsaveCharacter(ctx context.Context, tx *sql.Tx, account int64, c cardRow) (int64, error) {
	if err := s.Taste().Unjudged(ctx, tx, account, characterTaught(c.ID)); err != nil {
		return 0, err
	}
	var in inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil || in.Character == nil || in.Character.Saved == nil {
		return 0, err
	}
	saved := *in.Character.Saved
	mine, err := store.CharactersByID(ctx, tx, account, []int64{saved.ID})
	if err != nil {
		return 0, err
	}
	if len(mine) > 0 && mine[0] != saved {
		return 0, plugin.Refuse(http.StatusConflict, saved.Name+" has changed since, so they stay in Characters")
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM characters WHERE account_id=? AND id=?", account, saved.ID); err != nil {
		return 0, err
	}
	_, err = tx.ExecContext(ctx, "UPDATE dream_cards SET inputs=json_remove(inputs,'$.character.saved') WHERE id=?", c.ID)
	return saved.ID, err
}
