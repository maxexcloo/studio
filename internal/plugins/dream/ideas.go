package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var (
	errNothing = errors.New("Dream's mix has nothing to make")
	// errTight is errNothing where the mix has a card, but too large for what today allows.
	errTight  = fmt.Errorf("%w within today's allowance", errNothing)
	errLimits = errors.New("No configured Dream model meets the project's limits")
	errSource = errors.New("Dream couldn't read the last frame of the clip to continue")
	errLoRAs  = errors.New("A comparison's side would run without a LoRA it names")
	errSame   = errors.New("A comparison's sides would run the same request")
)

// inputs is what a card was made from, kept as its Why and read again when its jobs are built.
type inputs struct {
	Project string   `json:"project,omitempty"`
	Likes   []string `json:"likes,omitempty"`
	Styles  string   `json:"styles,omitempty"`
	Sides   []side   `json:"sides,omitempty"`
	Prompts []string `json:"prompts,omitempty"`
	Model   string   `json:"model,omitempty"`
	// Title names what a written idea shows, in a few words.
	Title      string  `json:"title,omitempty"`
	References []int64 `json:"referenceIds,omitempty"`
	Steered    int64   `json:"steeredBy,omitempty"`
	SourceID   int64   `json:"sourceMedia,omitempty"`
	// Params are request settings every member keeps, such as a source's LoRAs and size.
	Params map[string]any `json:"params,omitempty"`
	Series string         `json:"series,omitempty"`
	// Change names the Library change template a change card applies, and Mode whether it edits
	// the image itself or recreates it with the source's seed.
	Change string `json:"change,omitempty"`
	Mode   string `json:"mode,omitempty"`
	// Roles are the references' roles, in order; without one a reference takes its kind's default.
	Roles []string `json:"referenceRoles,omitempty"`
	// Muted are the reference clips sent without their sound.
	Muted []int64 `json:"mutedReferences,omitempty"`
	// Characters are the saved characters a project's idea shows, whose pictures its jobs take as
	// references where their model does.
	Characters []int64 `json:"characters,omitempty"`
	// Character is whom a character card holds.
	Character *characterInput `json:"character,omitempty"`
	// look is a new image idea's drawn look, which later ideas balance against.
	look
	// Motion is a clip's plan, which later clips balance against.
	Motion *motion.Plan `json:"motion,omitempty"`
	// Writer is the text model that wrote the card's prompt, or its sides' where it has Prompts.
	Writer string `json:"writer,omitempty"`
}

// side is one variant of a comparison: same idea and seed, one setting changed.
type side struct {
	// Label says what sets the side apart, empty where that is a model without a name.
	Label  string         `json:"label"`
	Model  string         `json:"model,omitempty"`
	Params map[string]any `json:"params,omitempty"`
}

const seriesLength = 4

// theme finds a project's Animate theme, stored by its ID or its writer instruction; an unknown
// one is a writer instruction of its own.
func (b builder) theme(theme string) (library.Template, error) {
	themes, err := library.Templates(b.ctx, b.s.Store, b.account, "animate")
	if err != nil {
		return library.Template{}, err
	}
	for _, style := range themes {
		if style.ID == theme || style.Instruction == theme && !style.Pick {
			// A modifier only adjusts a theme, so it gives a project none.
			if style.Modifier {
				return library.Template{}, nil
			}
			style.Instruction, err = style.Direction(b.ctx, b.s.Store, b.account, "", b.rng)
			return style, err
		}
	}
	if strings.HasPrefix(theme, "animate:") {
		// A retired or disabled built-in template ID shouldn't be sent verbatim as a motion instruction.
		return library.Template{}, nil
	}
	return library.Template{Instruction: theme}, nil
}

// category is the deck mix group a card's source belongs to. A new video idea animates a gallery image
// first, so an animation is new.
func category(source string) string {
	switch source {
	case "comparison":
		return "comparison"
	case "revisit", "series", "remaster", "extend", "change":
		return "existing"
	case "love", "character":
		return ""
	}
	return "new"
}

// plain reports whether the card is a clip written without a picture only as there was none to open
// on. An exploring or cloud turn, or a project's idea, is written so by choice.
func (c card) plain() bool {
	return c.Kind == "video" && c.Source == "taste" && c.Provider != store.ProviderCloud
}

// deckOrder lists the mix categories furthest below their share of the recent deck first. Videos
// cost much more time per comparison, so their comparison share scales down while keeping user
// ratios intact (0 stays 0; 100% comparison stays comparison).
func deckOrder(counts map[string]int, kind string, p personal) []string {
	comp := p.MixComparisons
	if kind == "video" && comp > 0 && p.MixNew+p.MixExisting > 0 {
		comp = max(1, comp/4)
	}
	mix := map[string]int{"new": p.MixNew, "comparison": comp, "existing": p.MixExisting}
	sum := float64(mix["new"] + mix["comparison"] + mix["existing"])
	total := float64(counts["new"] + counts["comparison"] + counts["existing"])
	deficit := func(kind string) float64 {
		have := 0.0
		if total > 0 {
			have = float64(counts[kind]) / total
		}
		return float64(mix[kind])/sum - have
	}
	order := slices.DeleteFunc([]string{"new", "comparison", "existing"}, func(kind string) bool { return mix[kind] == 0 })
	slices.SortStableFunc(order, func(a, b string) int {
		switch da, db := deficit(a), deficit(b); {
		case da > db:
			return -1
		case da < db:
			return 1
		}
		return mix[b] - mix[a]
	})
	return order
}

// turn spreads a share of turns evenly: it is true for about share of consecutive values of n.
func turn(n int, share float64) bool {
	return math.Floor(float64(n+1)*share) > math.Floor(float64(n)*share)
}

// exploreShare is how often new ideas explore, following how well explored ideas are liked against
// learnt ones (accepted ideas count for neither): most ideas build on what they made and liked, and
// a minority are new concepts. Familiar and exploratory levels meet the balanced share halfway
// from its low and high bounds.
func exploreShare(ctx context.Context, tx *sql.Tx, account int64, exploration string) (float64, error) {
	const start, low, high = .35, .2, .55
	rates := map[bool][2]float64{}
	rows, err := tx.QueryContext(ctx, `SELECT c.source='explore',
		count(CASE WHEN EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='like') THEN 1 END),count(*)
		FROM (SELECT * FROM dream_cards WHERE account_id=? AND status='decided' AND source IN ('explore','taste','project','steer')
		AND (pass_reason='' OR pass_reason IN ('taste','skip')) ORDER BY id DESC LIMIT 200) c
		WHERE NOT EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='keep')
			OR EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='like') GROUP BY 1`, account)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var explored bool
		var kept, total float64
		if err := rows.Scan(&explored, &kept, &total); err != nil {
			return 0, err
		}
		rates[explored] = [2]float64{kept, total}
	}
	rate := func(explored bool) float64 { return (rates[explored][0] + 1) / (rates[explored][1] + 2) }
	share := min(high, max(low, start*rate(true)/rate(false)))
	switch exploration {
	case "familiar":
		share = (share + low) / 2
	case "exploratory":
		share = (share + high) / 2
	}
	return share, rows.Err()
}

func (s *service) propose(ctx context.Context, a store.Account, state accountState, kind string, provider store.Provider, models, cloud []string,
	cards map[string]queue.Capabilities, available int, catalogue map[string][]string, families map[string]string,
	fits func(model string, stack []string) bool, shapes map[string]shape, lean leaning, full func(source string) bool, before card) (card, error) {
	// before is the card written ahead that a new one would run in place of: only the cards that go
	// first are drafted then, and of those only More Like This builds on liked prompts.
	firstOnly := before.ID != 0
	ctx, writers := radiance.WithWriters(ctx)
	steering := !firstOnly
	if firstOnly {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM dream_steers WHERE account_id=? AND remaining>0)", a.ID).Scan(&steering)
		}); err != nil {
			return card{}, err
		}
	}
	var prompts []taste.Liked
	var err error
	if steering {
		if prompts, err = s.Taste.Inspiration(ctx, lean.facts, a.ID, "dream"); err != nil {
			return card{}, err
		}
	}
	var modifiers []library.Template
	if kind == "video" {
		if modifiers, err = s.modifiers(ctx, a); err != nil {
			return card{}, err
		}
	}
	// Read here, as the Library's names are not the draft's transaction's to read.
	names := map[string]string{}
	for _, model := range models {
		names[model] = radiance.NameOfModel(ctx, s.Store, model)
	}
	distilled, guidance := map[string]bool{}, map[string]float64{}
	for model, sh := range shapes {
		distilled[model] = sh.distilled
	}
	for model, card := range cards {
		guidance[model] = card.Guidance
	}
	// The card is drafted in a read, which may take a while over a large gallery, and written
	// afterwards only if Dream's state hasn't changed meanwhile. Anything the writer can't
	// write gives way once to what needs no writing (skipNew).
	var c card
	var dropSteers bool
	var draft writing
	var failure error
	for skipNew := false; ; skipNew = true {
		c, dropSteers, draft = card{}, false, writing{}
		err = s.Store.Read(ctx, func(tx *sql.Tx) error {
			current, err := s.readState(ctx, tx, a)
			if err != nil {
				return err
			}
			if current.stopped() || current.Version != state.Version {
				return errConflict
			}
			b := builder{s: s, tx: tx, ctx: ctx, account: a, settings: current.Effective, kind: kind, provider: provider,
				models: models, cloud: cloud, cards: cards, names: names, available: available, prompts: prompts, modifiers: modifiers, listed: catalogue, shapes: shapes, steering: lean.steering,
				learnt: learnt{families: families, fits: fits, distilled: distilled, guidance: guidance, reword: s.Assistant != nil && !skipNew}, dropSteers: &dropSteers, draft: &draft,
				rng: rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))}
			if err := tx.QueryRowContext(ctx, `SELECT count(*),count(CASE kind WHEN ? THEN 1 END) FROM dream_cards WHERE account_id=?`, kind, a.ID).
				Scan(&b.count, &b.kindCount); err != nil {
				return err
			}
			if b.learnt.scores, err = axisScores(ctx, tx, a.ID, s.picks, 0); err != nil {
				return err
			}
			if b.learnt.subjects, b.learnt.spread, err = subjectRecords(ctx, tx, a.ID); err != nil {
				return err
			}
			if b.learnt.loras, err = library.ReadLoRAs(ctx, tx); err != nil {
				return err
			}
			if b.learnt.own, err = ownLoRAs(ctx, tx, a.ID); err != nil {
				return err
			}
			b.catalogue = suited(catalogue, b.learnt.loras)
			if b.mix, err = readMix(ctx, tx, a.ID, kind); err != nil {
				return err
			}
			if b.mix.added, err = library.ModelsAdded(ctx, tx); err != nil {
				return err
			}
			if err = s.keepRun(ctx, tx, a.ID, kind, &b.mix); err != nil {
				return err
			}
			b.mix.lean = lean
			b.learnt.poor = func(model string) bool { return b.mix.judged["model:"+model].poor() }
			if err = s.steerByQuality(ctx, tx, a.ID, &b.mix); err != nil {
				return err
			}
			// More Like This, series, continuations and remasters take their turns before the mix
			// while the feed has room. A mix category with no room is skipped.
			steered, series := b.steered, b.series
			if skipNew {
				none := func() (card, error) { return card{}, nil }
				steered, series = none, none
			}
			firsts := []func() (card, error){steered, series, b.pacedContinuation, b.remaster}
			// A draft is remade in full before it would be continued.
			if b.settings.DraftFirst {
				firsts = []func() (card, error){steered, series, b.remaster, b.pacedContinuation}
			}
			// A clip written without a picture gives way to an image they like, as a new clip does.
			if before.plain() {
				firsts = append(firsts, b.animate)
			}
			for _, first := range firsts {
				if full("") {
					break
				}
				if c, err = first(); err != nil {
					return err
				}
				if c.Prompt != "" {
					if c.Source == "steer" {
						if err := b.history(&draft); err != nil {
							return err
						}
					} else if c.Source == "series" {
						draft.excluded = b.steering.Phrases()
					}
					b.finish(&c)
					return nil
				}
			}
			if firstOnly {
				return errNothing
			}
			counts := map[string]int{}
			rows, err := tx.QueryContext(ctx, `SELECT source FROM dream_cards WHERE account_id=? AND kind=? AND source NOT IN ('love','character') AND status!='withdrawn'
				ORDER BY id DESC LIMIT 50`, a.ID, kind)
			if err != nil {
				return err
			}
			for rows.Next() {
				var source string
				if err := rows.Scan(&source); err != nil {
					rows.Close()
					return err
				}
				counts[category(source)]++
			}
			if err := errors.Join(rows.Err(), rows.Close()); err != nil {
				return err
			}
			nothing := errNothing
			for _, group := range deckOrder(counts, kind, current.Effective) {
				if full(group) || skipNew && (group == "new" || group == "existing" && kind == "image") {
					continue
				}
				switch group {
				case "new":
					c, err = b.idea()
				case "comparison":
					c, err = b.comparison()
				case "existing":
					c, err = b.existing()
				}
				if err != nil {
					return err
				}
				if c.Prompt != "" && c.Members > available {
					nothing = errTight
				} else if c.Prompt != "" {
					if c.Source == "change" || c.Source == "revisit" || c.Source == "series" || c.Axis == "wording" {
						draft.excluded = b.steering.Phrases()
					} else if c.Source == "comparison" && c.Axis == "model" && c.Kind == "image" {
						draft.excluded = b.steering.Phrases()
					} else if c.Source != "explore" && c.Source != "taste" && c.Source != "project" {
						draft = writing{}
					} else if err := b.history(&draft); err != nil {
						return err
					}
					b.finish(&c)
					return nil
				}
			}
			// With nothing else to make, a continuation needn't take turns.
			if !full("") {
				if c, err = b.continuation(); err != nil {
					return err
				}
				if c.Prompt != "" {
					draft = writing{}
					b.finish(&c)
					return nil
				}
			}
			return nothing
		})
		if errors.Is(err, errNothing) && skipNew {
			return card{}, unwritten(failure)
		}
		if err != nil {
			return card{}, err
		}
		// The writer runs between the read and the write, before the card claims a model.
		failure = s.writeCard(ctx, a, &c, draft)
		if failure == nil {
			break
		}
		// One the writer can't write uses its turn, so More Like This never holds Dream on it.
		if c.Source == "steer" && errors.Is(failure, radiance.ErrUnusable) {
			if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, `UPDATE dream_steers SET remaining=remaining-1 WHERE account_id=?`, a.ID)
				return err
			}); err != nil {
				return card{}, err
			}
		}
		if firstOnly {
			return card{}, errNothing
		}
		if skipNew {
			return card{}, unwritten(failure)
		}
	}
	if c.Kind == "video" && c.Source == "remaster" {
		// One that can't be adapted keeps its prompt, as the clip they liked was made from it.
		_ = s.writeRemasterPrompt(ctx, a, &c, draft.source, draft.excluded)
	} else if c.Kind == "video" && c.Source != "comparison" {
		if err := s.writeClip(ctx, a, &c, cards, state.work.VideoSeconds, state.Effective.LongClips); err != nil &&
			(c.Source == "extend" || (c.Source == "animate" && s.Assistant != nil)) {
			// Never queue an unwritten extend card or a static image-prompt animate card when a writer is active.
			if firstOnly {
				return card{}, errNothing
			}
			return card{}, errUnwritten
		}
	}
	c.wroteBy(writers)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		current, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if current.stopped() || current.Version != state.Version {
			return errConflict
		}
		// Undo may have taken back the clip while its remake or continuation was written.
		if c.Source == "remaster" || c.Source == "extend" {
			var hidden bool
			if err := tx.QueryRowContext(ctx, "SELECT hidden FROM media WHERE id=?", c.SourceID).Scan(&hidden); err != nil || hidden {
				return cmp.Or(err, errConflict)
			}
		}
		if dropSteers {
			if _, err := tx.ExecContext(ctx, `DELETE FROM dream_steers WHERE account_id=?`, a.ID); err != nil {
				return err
			}
		}
		if c.Source == "steer" {
			if _, err := tx.ExecContext(ctx, `UPDATE dream_steers SET remaining=remaining-1 WHERE account_id=?`, a.ID); err != nil {
				return err
			}
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,axis,subject,kind,status,prompt,reason,source_id,created_at,project_id,provider,inputs)
			VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?) RETURNING id`, a.ID, c.Format, c.Members, c.Source, c.Question, c.Axis, c.Subject, c.Kind,
			c.Prompt, c.Reason, c.SourceID, c.CreatedAt, c.ProjectID, c.Provider, string(c.Inputs)).Scan(&c.ID)
	})
	return c, err
}

// writeCard has the writer write what a drafted card needs written, or says why it can't.
func (s *service) writeCard(ctx context.Context, a store.Account, c *card, draft writing) error {
	draft.context = s.contextOf(ctx, a.ID, draft.origin)
	switch {
	case c.Axis == "wording":
		return s.writeWording(ctx, a, c, draft)
	case draft.change != "":
		return s.writeChange(ctx, a, c, draft)
	case len(draft.shots) > 0:
		return s.writeSeries(ctx, a, c, draft)
	case c.Source == "comparison" && c.Axis == "model" && c.Kind == "image":
		return s.writeComparisonPrompts(ctx, a, c, draft.source, draft.excluded)
	case draft.template != "":
		return s.writeIdea(ctx, a, c, draft)
	}
	return nil
}

// builder drafts one new card for an account inside the proposing read.
type builder struct {
	s        *service
	tx       *sql.Tx
	ctx      context.Context
	account  store.Account
	settings personal
	kind     string
	provider store.Provider
	models   []string
	// cloud are the cloud models a Radiance kind's new ideas may take a turn on.
	cloud []string
	// cards are the Radiance models' capabilities, and names what a card's reason calls each model.
	cards     map[string]queue.Capabilities
	names     map[string]string
	available int
	prompts   []taste.Liked
	// modifiers are the Animate modifiers the account ticked.
	modifiers []library.Template
	catalogue map[string][]string
	// listed is the catalogue with the LoRAs only a recipe may bring, such as speed ones.
	listed    map[string][]string
	shapes    map[string]shape
	learnt    learnt
	steering  taste.Steering
	count     int
	kindCount int
	// dropSteers is set when More Like This's result names a Taste exclusion.
	dropSteers *bool
	mix        mix
	rng        *rand.Rand
	// exploring has animate try another model, whatever Draft First would draft on.
	exploring bool
	// draft is what a new idea's writer is given.
	draft *writing
}

// excluded reports whether a prompt names a word or tag the account's Taste never includes, leaving
// out the labels of a model's format.
func excluded(prompt string, never []string) bool {
	text := h3.Descriptive(prompt)
	return slices.ContainsFunc(never, func(e string) bool { return taste.Mentions(text, e) })
}

// unwanted reports whether any prompt a card would run names what the account's Taste never includes.
func (c card) unwanted(never []string) bool {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	return slices.ContainsFunc(append(in.Prompts, c.Prompt), func(prompt string) bool { return excluded(prompt, never) })
}

// usable keeps the sources new work may build on: none whose prompt, caption or tags name a Taste
// exclusion and, while Dream's taste is off, only results liked in Dream rather than in the gallery. While Dream's
// taste is on, sources naming an explicit disliked word or tag are skipped unless none would
// remain.
func (b builder) usable(bases []base) []base {
	bases = slices.DeleteFunc(bases, func(x base) bool {
		return excluded(strings.Join(append([]string{x.prompt, x.caption}, x.tags...), "\n"), b.steering.Phrases()) || (!b.steering.On && !x.dreamLiked)
	})
	disliked := softDislikes(b.steering)
	if len(disliked) == 0 || len(bases) == 0 {
		return bases
	}
	if preferred := slices.DeleteFunc(slices.Clone(bases), func(x base) bool {
		return excluded(x.prompt, disliked)
	}); len(preferred) > 0 {
		return preferred
	}
	return bases
}

// finish fills in what every card has, before it's written.
func (b builder) finish(c *card) {
	c.Kind, c.CreatedAt = b.kind, time.Now().UnixMilli()
	if c.Provider == "" {
		c.Provider = b.provider
	}
	if c.Format == "" {
		c.Format = "single"
	}
	if c.Members == 0 {
		c.Members = 1
	}
	if b.kind == "video" && c.Source != "remaster" {
		c.clip.excluded = b.steering.Phrases()
		var notes []taste.Note
		if b.steering.On {
			notes, _ = b.s.Taste.Notes(b.ctx, b.tx, b.account.ID, shownNotes)
		}
		c.clip.taste = clipTasteLines(b.steering, b.rng, notes)
		c.clip.avoided = softDislikes(b.steering)
		if c.ProjectID != nil {
			if p, err := b.project(c.ProjectID); err == nil && p != nil {
				// A clip that opens on a picture keeps whoever it shows.
				if c.clip.opening == 0 && c.Source == "project" {
					p.Brief.cast, _ = castLines(b.ctx, b.tx, b.account.ID, p.Cast)
				}
				c.clip.context = p.context()
			}
		}
	}
	if len(c.Inputs) == 0 {
		c.Inputs = json.RawMessage("{}")
	}
}

func withInputs(c card, in inputs) card {
	c.Inputs, _ = json.Marshal(in)
	return c
}

// steered is the next More Like This idea, while the account's steer lasts.
func (b builder) steered() (card, error) {
	if b.kind != "image" || b.available < 1 {
		return card{}, nil
	}
	var cardID, mediaID int64
	var prompt, model string
	err := b.tx.QueryRowContext(b.ctx, `SELECT s.card_id,s.media_id,m.prompt,m.model FROM dream_steers s JOIN media m ON m.id=s.media_id
		WHERE s.account_id=? AND s.remaining>0 AND m.deleted_at IS NULL`, b.account.ID).Scan(&cardID, &mediaID, &prompt, &model)
	if errors.Is(err, sql.ErrNoRows) {
		return card{}, nil
	}
	if err != nil {
		return card{}, err
	}
	if excluded(prompt, b.steering.Phrases()) {
		*b.dropSteers = true
		return card{}, nil
	}
	if !slices.Contains(b.models, model) && len(b.models) > 0 {
		model = b.mix.model(b.models, b.learnt.scores, b.rng)
	}
	c := card{Source: "steer", SourceID: &mediaID, Reason: "More like a result you kept", Prompt: trimPrompt(prompt)}
	*b.draft = writing{template: c.Prompt, kind: b.kind, model: model, basis: prompt, origin: mediaID,
		liked: b.liked(false, prompt), known: b.learnt.loras, shape: b.shapes[model], card: b.cards[model], lean: b.steering}
	return withInputs(c, inputs{Steered: cardID, SourceID: mediaID, Model: model, Likes: []string{prompt}}), nil
}

// clipProjectShare is how often a new clip that doesn't explore follows a project's brief, without a
// picture to open on.
const clipProjectShare = .25

// idea is a new idea: a project's brief, a prompt learnt from the account's likes, or exploration,
// on a model drawn from the mix. Exploring takes turns over trying another model, an untried LoRA
// and a new concept alone. A new clip animates a gallery image not yet animated, liked ones first,
// but for its exploring turns, of which half write their own opening scene, and its project and cloud
// turns, which all do; without such an image every clip's opening scene is written.
func (b builder) idea() (card, error) {
	clips := b.kind == "video"
	// Asking for variety makes Balanced exploratory; Familiar stays as chosen.
	exploration := b.settings.Exploration
	if exploration == "balanced" && b.steering.Explore {
		exploration = "exploratory"
	}
	share, err := exploreShare(b.ctx, b.tx, b.account.ID, exploration)
	if err != nil {
		return card{}, err
	}
	b.settings.Exploration = exploration
	turns, onProject := b.count, b.count%2 == 0
	if clips {
		turns, onProject = b.kindCount, b.rng.Float64() < clipProjectShare
	}
	exploring := turn(turns, share)
	if !exploring && onProject {
		p, err := enabledProject(b.ctx, b.tx, b.account.ID, b.models)
		if err != nil {
			return card{}, err
		}
		if p.ID != 0 {
			return b.projectIdea(p)
		}
	}
	// A turn on a cloud model keeps its model while exploring; Taste leaning to cloud results takes
	// more turns, and leaning away none.
	cloudTurns, cloudLean := cloudShare, b.steering.TraitLean("cloud")
	if cloudLean > 1 {
		cloudTurns = cloudPreferredShare
	}
	onCloud := len(b.cloud) > 0 && cloudLean >= 1 && turn(turns, cloudTurns)
	if clips && !onCloud && (!exploring || b.rng.IntN(2) == 0) {
		b.exploring = exploring
		if !exploring && b.rng.Float64() < chatShare {
			if c, err := b.chatted(); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		if c, err := b.animate(); err != nil || c.Prompt != "" {
			return c, err
		}
	}
	in := inputs{Model: b.mix.model(b.models, b.learnt.scores, b.rng)}
	if onCloud {
		in.Model = b.mix.model(b.cloud, b.learnt.scores, b.rng)
	}
	fixedModel := onCloud
	params := map[string]any{}
	// made is a taste idea made as its basis was: on its model, at its size, with its LoRAs.
	var made bool
	loraLean := b.steering.TraitLean("loras")
	var c card
	var aim, approach, basis string
	var origin int64
	var offered []lora
	if len(b.prompts) > 0 && !exploring {
		if basis, err = b.basis(); err != nil {
			return card{}, err
		}
		c = card{Source: "taste", Reason: "Learnt from your taste", Prompt: trimPrompt(basis)}
		in.Likes = []string{basis}
		source, err := b.source(basis)
		if err != nil {
			return card{}, err
		}
		origin = source.id
		if slices.Contains(b.models, source.model) && b.rng.IntN(2) == 0 {
			made = true
			in.Model, params, onCloud = source.model, carried(source.params), false
			// A LoRA Taste never wants, no longer installed or shown enough lately is left off, and where
			// that leaves none the writer is offered others in its place.
			stack := stackOf(params["loras"])
			kept := slices.DeleteFunc(slices.Clone(stack), func(l lora) bool {
				return !slices.Contains(b.catalogue[in.Model], l.Name) || b.mix.overused(l.Name)
			})
			if delete(params, "loras"); len(kept) > 0 {
				params["loras"] = kept
			} else if slices.ContainsFunc(stack, func(l lora) bool { return b.mix.overused(l.Name) }) && loraLean >= 1 {
				offered = b.offer(in.Model, slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), b.mix.overused), nil)
			}
		}
	} else {
		c = card{Source: "explore"}
		var open []string
		other := b.mix.explore(b.models, in.Model, exploration, b.rng)
		if other != "" && !fixedModel {
			open = append(open, "model")
		}
		var fresh string
		if !onCloud && loraLean >= 1 {
			fitting := slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), func(name string) bool {
				return b.learnt.loras.Conflict(nil, name, "") != ""
			})
			if fresh = b.mix.untried(fitting, b.rng); fresh != "" {
				open = append(open, "lora")
			}
		}
		switch append(open, "prompt")[b.mix.explored%(len(open)+1)] {
		case "model":
			in.Model, c.Reason, aim = other, b.trying(other), "another model, so show what it does well"
			if b.mix.lessLiked(other) {
				approach = lessLikedApproach
				if loraLean >= 1 {
					offered = b.experiment(other, b.catalogue[other], params)
				}
			}
		case "lora":
			params["loras"], c.Reason, aim = []lora{b.learnt.recorded(fresh)}, "Trying the "+b.learnt.loras.Name(fresh)+" LoRA", "the "+fresh+" LoRA"
		default:
			c.Reason, aim = "Exploring a new concept", newConcept
		}
		// The writer replaces this stand-in; without a written idea the card isn't made.
		c.Prompt = "A new idea exploring " + aim + "."
	}
	// What comparisons taught steers ideas only while Dream's taste is on. An experiment on a less liked
	// model has chosen its own LoRAs and guidance.
	if b.steering.On && !onCloud && !made && approach == "" {
		_, exploring := params["loras"]
		b.prefer(in.Model, params)
		// A LoRA drawn so, with a few others for the model, is only offered to the writer, which loads
		// one where it suits the idea it writes; a LoRA being explored is the idea's point.
		if drawn := stackOf(params["loras"]); !exploring && len(drawn) > 0 {
			offered = b.offer(in.Model, b.catalogue[in.Model], drawn)
			delete(params, "loras")
		}
	}
	// Taste leaning away from LoRAs loads none; leaning to them offers some of the model's.
	if !made && loraLean < 1 {
		offered = nil
		delete(params, "loras")
	} else if !made && loraLean > 1 && !onCloud && len(offered) == 0 && params["loras"] == nil && approach == "" {
		offered = b.offer(in.Model, b.catalogue[in.Model], nil)
	}
	if !onCloud && !made {
		b.aspect(in.Model, params)
	}
	if len(params) > 0 {
		in.Params = params
	}
	if onCloud {
		c.Provider = store.ProviderCloud
	}
	*b.draft = writing{template: c.Prompt, kind: b.kind, model: in.Model, loras: names(stackOf(params["loras"])),
		aim: aim, approach: approach, basis: basis, origin: origin, liked: b.liked(c.Source == "explore", basis), offered: offered, known: b.learnt.loras,
		shape: b.shapes[in.Model], card: b.cards[in.Model], lean: b.steering, onCloud: onCloud, sized: made}
	return withInputs(c, in), nil
}

// trying is why a card runs on a model exploring drew.
func (b builder) trying(model string) string {
	name := cmp.Or(b.names[model], radiance.ModelName(model))
	switch {
	case b.mix.isNew(model):
		return "Testing " + name + ", a newer model"
	case b.mix.lessLiked(model):
		return "Giving " + name + " another try"
	}
	return "Exploring " + name
}

// lessLikedApproach is what the writer is told of a model whose results the person has liked less.
const lessLikedApproach = "Results from this model have been liked less so far, so change the approach: lean into its prompting guide and what it does best, and try a fresh subject, style and way of wording it instead of the usual ones."

// experiment varies how a less liked model runs, by turns drawn evenly: clean, at the guidance a
// third up or down within its card's range, or with other LoRAs of the catalogue, which it returns to
// offer the writer.
func (b builder) experiment(model string, catalogue []string, params map[string]any) []lora {
	switch b.rng.IntN(3) {
	case 0:
		return b.offer(model, catalogue, nil)
	case 1:
		guidance := b.learnt.guidance[model]
		if guidance <= 1 || b.learnt.distilled[model] {
			break
		}
		next := guidance * 4 / 3
		if b.rng.IntN(2) == 0 {
			next = guidance * 2 / 3
		}
		if r := b.cards[model].GuidanceRange; len(r) == 2 {
			next = min(max(next, r[0]), r[1])
		}
		params["guidance_scale"] = max(1, math.Round(next*2)/2)
	}
	return nil
}

// source is the liked result a taste idea's basis came from, with its model and settings; empty
// for a basis that is no liked prompt of theirs.
func (b builder) source(basis string) (base, error) {
	i := slices.IndexFunc(b.prompts, func(l taste.Liked) bool { return l.Prompt == basis })
	if i < 0 || b.prompts[i].ID == 0 {
		return base{}, nil
	}
	return baseOf(b.ctx, b.tx, b.account.ID, b.prompts[i].ID, b.kind)
}

// newConcept is what an idea explores when it tries neither another model nor a LoRA.
const newConcept = "a new concept"

// basis is the liked prompt a taste idea builds on: one none of Dream's standing cards built on, half
// the time of the likedPool most liked of those and else of them all, or once each was, of those
// built on least the one left longest, so ideas go round everything they like.
func (b builder) basis() (string, error) {
	type use struct {
		prompt      string
		times, last int64
	}
	// A new concept or a project's idea lists liked prompts its writer only saw.
	rows, err := b.tx.QueryContext(b.ctx, `SELECT coalesce(c.inputs->>'$.likes[0]',m.prompt) AS basis,count(*),max(c.id) FROM dream_cards c LEFT JOIN media m ON m.id=c.source_id
		WHERE c.account_id=? AND c.source NOT IN ('explore','project','character','love') AND c.status NOT IN ('withdrawn','failed') AND basis IS NOT NULL GROUP BY basis`, b.account.ID)
	if err != nil {
		return "", err
	}
	all, err := store.Collect(rows, func(rows *sql.Rows) (u use, err error) { return u, rows.Scan(&u.prompt, &u.times, &u.last) })
	if err != nil {
		return "", err
	}
	used := map[string]use{}
	for _, u := range all {
		// The writer's prompts are trimmed, an item's may not be.
		key := strings.TrimSpace(u.prompt)
		had := used[key]
		used[key] = use{times: had.times + u.times, last: max(had.last, u.last)}
	}
	least := slices.MinFunc(b.prompts, func(x, y taste.Liked) int {
		ux, uy := used[strings.TrimSpace(x.Prompt)], used[strings.TrimSpace(y.Prompt)]
		return cmp.Or(cmp.Compare(ux.times, uy.times), cmp.Compare(ux.last, uy.last))
	})
	unused := slices.DeleteFunc(slices.Clone(b.prompts), func(l taste.Liked) bool { return used[strings.TrimSpace(l.Prompt)].times > 0 })
	if len(unused) == 0 {
		return least.Prompt, nil
	}
	return unused[b.reach(len(unused))].Prompt, nil
}

// reach draws one of n liked prompts, best liked first: half the time from the likedPool best, else
// from them all.
func (b builder) reach(n int) int {
	if b.rng.IntN(2) == 0 {
		n = min(n, likedPool)
	}
	return b.rng.IntN(n)
}

// prefer sets what the account's comparisons and Taste favour on a new card for model (prefer).
func (b builder) prefer(model string, params map[string]any) {
	prefer(params, model, b.catalogue[model], b.learnt, b.rng.Float64(), b.mix, b.rng)
}

// offeredLoRAs is how many LoRAs a writer is offered.
const offeredLoRAs = 3

// offer is up to offeredLoRAs of a catalogue for the writer to choose from, in no order: the first of
// those already drawn, one untried, and the rest drawn (drawLoRA), each at the strength Dream starts
// it from. LoRAs unseen cards and the latest results load rest, so the offer keeps changing.
func (b builder) offer(model string, catalogue []string, first []lora) []lora {
	rest := slices.DeleteFunc(slices.Clone(catalogue), func(name string) bool { return !b.mix.offers(name) })
	var out []lora
	add := func(l lora) {
		out = append(out, l)
		rest = slices.DeleteFunc(rest, func(name string) bool { return name == l.Name })
	}
	if len(first) > 0 {
		add(first[0])
	}
	if fresh := b.mix.untried(rest, b.rng); fresh != "" {
		add(b.learnt.recorded(fresh))
	}
	for len(out) < offeredLoRAs && len(rest) > 0 {
		add(b.learnt.favoured(b.mix.drawLoRA(rest, func(name string) float64 { return b.learnt.suits(name, model) }, b.rng)))
	}
	b.rng.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}

// cloudShare is how often a Radiance kind's new idea runs on a cloud model while the Cloud limit
// has room to spare.
const cloudShare = .1

// cloudPreferredShare is cloudShare while Taste leans to cloud results.
const cloudPreferredShare = .3

// ideaAspects are the aspect ratios an idea may take beside its model's own, as the composer offers them.
var ideaAspects = []float64{1, 4. / 5, 2. / 3, 3. / 4, 9. / 16, 3. / 2, 4. / 3, 16. / 9}

// aspect sets a new idea's shape, drawn from the model's own, landscape 3:2, portrait 2:3 and the
// aspects of each orientation the person likes or Taste learnt they like, each weighted by its
// orientation's learnt score and how they mark it, leaving out those they never want: an image's
// size at about the model's own pixels, or a clip's target aspect ratio, from which Radiance makes
// the model's canvas. Its pixels are those whose resolution Taste leans to most of what the model
// offers, the model's own while that leans no less. The model's own shape and pixels set nothing.
func (b builder) aspect(model string, params map[string]any) {
	own := b.shapes[model]
	if b.provider != store.ProviderRadiance || own.width <= 0 || own.height <= 0 {
		return
	}
	name := func(ratio float64) string { return strconv.FormatFloat(math.Round(ratio*100)/100, 'f', -1, 64) }
	ratios := []float64{float64(own.width) / float64(own.height), 3. / 2, 2. / 3}
	liked := slices.Collect(maps.Keys(b.steering.Shapes))
	for _, ref := range b.steering.Likes.Refs {
		if ref.Kind == "shapes" {
			liked = append(liked, ref.ID)
		}
	}
	for _, ratio := range ideaAspects {
		if slices.Contains(liked, taste.Orientation(ratio, 1)) {
			ratios = append(ratios, ratio)
		}
	}
	var shapes, weights []float64
	seen := map[string]bool{}
	total := 0.0
	for _, ratio := range ratios {
		key, orientation := name(ratio), taste.Orientation(ratio, 1)
		weight := (1 + b.steering.Shapes[orientation]) * b.steering.Lean("shapes", orientation)
		if ratio < .25 || ratio > 4 || seen[key] || weight <= 0 {
			continue
		}
		seen[key] = true
		shapes, weights, total = append(shapes, ratio), append(weights, weight), total+weight
	}
	if len(shapes) == 0 {
		return
	}
	ratio, draw := shapes[0], b.rng.Float64()*total
	for i, weight := range weights {
		if ratio = shapes[i]; draw < weight {
			break
		}
		draw -= weight
	}
	area := b.resolution(model, ratio)
	if name(ratio) == name(float64(own.width)/float64(own.height)) && area == own.width*own.height {
		return
	}
	if b.kind == "video" && area == own.width*own.height {
		params["target"] = map[string]string{"aspect_ratio": aspectRatio(ratio)}
		return
	}
	if size := b.cards[model].Fit(ratio, area); size != fmt.Sprintf("%dx%d", own.width, own.height) {
		params["size"] = size
	}
}

// tiers are the pixels an idea may take beside its model's own, as the composer's resolution tiers.
var tiers = map[string][]int{"image": {0.5e6, 1.05e6, 2.1e6, 4.2e6}, "video": {0.41e6, 0.92e6, 2.07e6}}

// resolution is the pixels, at a ratio, whose resolution Taste leans to most of those the model
// offers, as the composer offers them: an image model's own and larger, a video model's own and
// smaller, within its card's limit; the model's own while that leans no less, a draw among the
// rest otherwise.
func (b builder) resolution(model string, ratio float64) int {
	own := b.shapes[model]
	area := own.width * own.height
	lean := func(pixels int) float64 {
		width, height := radiance.Size(b.cards[model].Fit(ratio, pixels))
		return b.steering.Lean("resolutions", taste.Resolution(float64(width), float64(height)))
	}
	ownLean := lean(area)
	best, picks := ownLean, []int{area}
	for _, pixels := range tiers[b.kind] {
		limit := b.cards[model].MaxPixels
		larger := float64(pixels) >= float64(area)*.95
		if larger && float64(pixels) <= float64(area)*1.05 || limit > 0 && float64(pixels) > float64(limit)*1.02 || larger != (b.kind == "image") {
			continue
		}
		switch l := lean(pixels); {
		case l > best:
			best, picks = l, []int{pixels}
		case l == best && best != ownLean:
			picks = append(picks, pixels)
		}
	}
	return picks[b.rng.IntN(len(picks))]
}

// aspectRatio writes a shape as Radiance's w:h, the nearest with a height of at most 16.
func aspectRatio(ratio float64) string {
	width, height, miss := 1, 1, math.Inf(1)
	for h := 1; h <= 16; h++ {
		w := max(1, int(math.Round(ratio*float64(h))))
		if off := math.Abs(float64(w)/float64(h) - ratio); off < miss-1e-9 {
			width, height, miss = w, h, off
		}
	}
	return fmt.Sprintf("%d:%d", width, height)
}

func (b builder) projectIdea(p project) (card, error) {
	// The card's prompt opens with the description itself, unlabelled.
	prompt := strings.TrimPrefix(strings.Join(p.Brief.lines(), "\n"), "Brief: ")
	models := b.models
	if len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
	}
	in := inputs{Project: p.Name, Styles: p.Brief.Styles}
	recipes, err := b.recipes(p, models)
	if err != nil {
		return card{}, err
	}
	if len(recipes) > 0 {
		r := recipes[b.rng.IntN(len(recipes))]
		in.Model, in.Params = r.Model, recipeParams(r, b.provider)
	} else if len(models) > 0 {
		in.Model = b.mix.model(models, b.learnt.scores, b.rng)
	}
	// What they liked in the project's chats leads the liked prompts its writer sees.
	liked, err := chatLikes(b.ctx, b.tx, b.account.ID, p.ID)
	if err != nil {
		return card{}, err
	}
	draft := writing{kind: b.kind, model: in.Model, loras: names(stackOf(in.Params["loras"])), known: b.learnt.loras, liked: append(liked, b.liked(false, "")...), project: &p,
		shape: b.shapes[in.Model], card: b.cards[in.Model], lean: b.steering, sized: in.Params["size"] != nil}
	c := card{Source: "project", ProjectID: &p.ID, Reason: "Following the project brief for " + p.Name, Prompt: trimPrompt(prompt)}
	draft.template = c.Prompt
	*b.draft = draft
	return withInputs(c, in), nil
}

// recipes are the project's recipes that make this kind now: on one of its models, with every LoRA
// there to load. Without one the project's ideas run as they would without recipes.
func (b builder) recipes(p project, models []string) ([]store.Recipe, error) {
	if len(p.Constraints.Recipes) == 0 {
		return nil, nil
	}
	saved, err := store.ReadRecipes(b.ctx, b.tx, b.account.ID)
	return slices.DeleteFunc(saved, func(r store.Recipe) bool {
		return r.Kind != b.kind || !slices.Contains(models, r.Model) ||
			!slices.ContainsFunc(p.Constraints.Recipes, func(name string) bool { return strings.EqualFold(name, r.Name) }) ||
			slices.ContainsFunc(r.Settings.LoRAs, func(l store.LoRA) bool { return !slices.Contains(b.listed[r.Model], l.Name) })
	}), err
}

// recipeParams are a recipe's settings as a card's request fields.
func recipeParams(r store.Recipe, provider store.Provider) map[string]any {
	params := map[string]any{}
	raw, _ := json.Marshal(r.Settings.Fields(r.Kind, provider))
	_ = json.Unmarshal(raw, &params)
	if len(r.Settings.LoRAs) > 0 {
		loras := make([]lora, len(r.Settings.LoRAs))
		for i, l := range r.Settings.LoRAs {
			loras[i] = lora{l.Name, l.Strength}
		}
		params["loras"] = loras
	}
	return params
}

// liked are the liked prompts a new idea's writer sees, with their rendered captions, drawn
// afresh from all the account's liked, its best liked more often (reach), so no idea works through
// them all: likedPrompts of them, exploreLikedPrompts for a new concept. A taste idea's basis always comes first.
func (b builder) liked(explore bool, basis string) []taste.Liked {
	least, most := likedPrompts[0], likedPrompts[1]
	if explore {
		least, most = exploreLikedPrompts[0], exploreLikedPrompts[1]
	}
	n := min(len(b.prompts), least+b.rng.IntN(most-least+1))
	var out []taste.Liked
	picked := map[int]bool{}
	if i := slices.IndexFunc(b.prompts, func(l taste.Liked) bool { return l.Prompt == basis }); i >= 0 {
		out, picked[i], n = append(out, b.prompts[i]), true, max(n, 1)
	}
	for len(out) < n {
		if i := b.reach(len(b.prompts)); !picked[i] {
			out, picked[i] = append(out, b.prompts[i]), true
		}
	}
	return out
}

// How many liked prompts a new idea's writer sees, fewest and most; a new concept sees fewer, so
// familiar motifs don't lead it.
var (
	likedPrompts        = [2]int{3, 4}
	exploreLikedPrompts = [2]int{1, 3}
)

// likedPool is how many of the best liked prompts new ideas draw from half the time.
const likedPool = 200

// comparison is a gallery image or liked clip made two or three ways with one seed, varying one
// thing; its project's limits bound every side. Clips take long to make, so theirs compare only two
// sides, with and without a LoRA or at two of its strengths.
func (b builder) comparison() (card, error) {
	clips := b.kind == "video"
	bases, err := likedBases(b.ctx, b.tx, b.account.ID, b.kind, "comparison", basePool, clips)
	if bases = b.usable(bases); err != nil {
		return card{}, err
	}
	for _, source := range bases {
		p, err := b.project(source.projectID)
		if err != nil {
			return card{}, err
		}
		models, available := b.models, b.available
		if clips {
			if source = b.remade(source, p); source.model == "" {
				continue
			}
			models, available = []string{source.model}, 2
		}
		axes := comparisonAxes(source, models, b.catalogue, p, b.learnt, b.rng)
		if clips {
			axes = slices.DeleteFunc(axes, func(x axis) bool { return x.name == "cfg" || x.name == "wording" })
		}
		if len(axes) == 0 {
			continue
		}
		x, sides := drawAxis(axes, available)
		for i, s := range sides {
			sides[i].Label = cmp.Or(s.Label, b.names[s.Model])
		}
		c := card{Format: "pair", Members: len(sides), Source: "comparison", Question: x.question, Axis: x.name, Subject: x.subject, SourceID: &source.id,
			Reason: x.why(map[bool]string{false: "an image you ", true: "a clip you "}[clips]+source.standing, b.learnt.loras), Prompt: trimPrompt(source.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		in := inputs{Sides: sides, SourceID: source.id, Likes: source.likes()}
		if clips {
			// Every side starts from the clip's own pictures and runs as long.
			in.References, in.Roles, in.Muted, in.Params = source.references, source.roles, source.muted, map[string]any{}
			if seconds, ok := source.params["seconds"]; ok {
				in.Params["seconds"] = seconds
			}
			clipSettings(in.Params, b.cards[source.model], 0)
		} else if x.name == "model" {
			// Remember the source model so the writer adapts each other model's side to its own guide.
			b.draft.source = source.model
		} else if x.name == "wording" {
			*b.draft = writing{kind: b.kind, model: source.model, source: c.Prompt, change: reworded}
		}
		return withInputs(c, in), nil
	}
	return card{}, nil
}

// remade is a clip as a LoRA comparison makes it again: on its own model where that takes LoRAs,
// else with only its prompt and pictures on one its project allows that does and that starts, and
// ends where the clip does, on a picture. Its model is "" without one.
func (b builder) remade(clip base, p *project) base {
	needsStart := len(clip.references) > 0
	needsEnd := slices.Contains(clip.roles, "end")
	if slices.Contains(b.models, clip.model) && len(b.catalogue[clip.model]) > 0 {
		if card, ok := b.cards[clip.model]; !ok || (!needsStart || card.StartFrame) && (!needsEnd || card.EndFrame) {
			return clip
		}
	}
	models := slices.DeleteFunc(slices.Clone(b.models), func(m string) bool {
		return len(b.catalogue[m]) == 0 || p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, m) ||
			(needsStart && !b.cards[m].StartFrame) || (needsEnd && !b.cards[m].EndFrame) ||
			slices.ContainsFunc(clip.roles, func(role string) bool {
				return role != "" && !(role == "start" && b.cards[m].StartFrame || role == "end" && b.cards[m].EndFrame)
			})
	})
	clip.model, clip.params = "", nil
	if len(models) > 0 {
		clip.model = b.mix.model(models, b.learnt.scores, b.rng)
	}
	return clip
}

// project reads a card source's project while it is active; nil without one.
func (b builder) project(id *int64) (*project, error) {
	if id == nil {
		return nil, nil
	}
	p, err := getProject(b.ctx, b.tx, b.account.ID, *id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && p.Archived {
		return nil, nil
	}
	return &p, err
}

// seriesShare is the share of image turns that start a series from a liked image.
const seriesShare = .02

// outings are the series outings: one night or one day through its own times.
var outings = []struct {
	title string
	times []string
}{
	{"One Night", []string{"dusk, the last light fading", "early evening", "late evening", "midnight", "the small hours", "just before dawn"}},
	{"One Day", []string{"early morning, soft low sun", "mid-morning", "midday", "early afternoon", "late afternoon", "golden hour"}},
}

// series follows a gallery image's character through four places and times of one outing,
// on its model with its LoRAs, size and references, each shot building on the ones before.
func (b builder) series() (card, error) {
	if b.kind != "image" || b.settings.MixExisting == 0 || b.available < seriesLength || !turn(b.kindCount, seriesShare) {
		return card{}, nil
	}
	bases, err := likedBases(b.ctx, b.tx, b.account.ID, "image", "series", 20, true)
	if bases = b.usable(bases); err != nil || len(bases) == 0 {
		return card{}, err
	}
	source := bases[0]
	p, err := b.project(source.projectID)
	if err != nil {
		return card{}, err
	}
	// A series moves from place to place, which a brief that names its own rules out.
	if p.placed() {
		return card{}, nil
	}
	outing := outings[b.rng.IntN(len(outings))]
	scenes, err := newScenes(b.ctx, b.tx, b.account.ID, seriesLength, b.steering.Avoided(), b.rng)
	if err != nil {
		return card{}, err
	}
	first := b.rng.IntN(len(outing.times) - seriesLength + 1)
	in := inputs{Series: outing.title, SourceID: source.id, Model: source.model, Likes: source.likes(),
		Params: carried(source.params), References: source.references}
	// Each shot moves the character to one place alone: naming the source's setting or the other
	// places beside it makes a model draw them as a collage of panels.
	var shots []string
	for i, scene := range scenes {
		at := outing.times[first+i]
		shots = append(shots, "Move the scene to "+scene.Place+", "+at+", and catch the character "+scene.Activity+", or doing something as specific where that clashes with them or the place: replace the whole setting, background and light, keep the same character with their look and clothing, and show one single scene."+p.within())
		in.Prompts = append(in.Prompts, trimPrompt(source.prompt)+"\nThe same character, now at "+scene.Place+", "+at+".")
	}
	c := card{Format: "set", Members: seriesLength, Source: "series", SourceID: &source.id, Reason: outing.title + " with a result you " + source.standing,
		Prompt: trimPrompt(source.prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	*b.draft = writing{kind: b.kind, model: source.model, source: source.prompt, origin: source.id, mode: "recreate", shots: shots,
		loras: names(stackOf(in.Params["loras"])), known: b.learnt.loras}
	return withInputs(c, in), nil
}

// existing revisits a gallery image on its model with its LoRAs and size, its prompt rewritten as a
// fresh scene, changes one for
// changeShare of image turns, or animates one; continueShareFor of clips extends a liked clip
// instead.
func (b builder) existing() (card, error) {
	if b.kind == "video" {
		if turn(b.kindCount, continueShareFor(b.settings.LongClips)) {
			if c, err := b.extend(0); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		if b.rng.Float64() < chatShare {
			if c, err := b.chatted(); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		if c, err := b.bridge(); err != nil || c.Prompt != "" {
			return c, err
		}
		return b.animate()
	}
	if turn(b.kindCount, changeShare) {
		if c, err := b.change(); err != nil || c.Prompt != "" {
			return c, err
		}
	}
	bases, err := likedBases(b.ctx, b.tx, b.account.ID, "image", "revisit", 20, true)
	if bases = b.usable(bases); err != nil || len(bases) == 0 {
		return card{}, err
	}
	source := bases[0]
	p, err := b.project(source.projectID)
	if err != nil {
		return card{}, err
	}
	c := card{Source: "revisit", SourceID: &source.id, Reason: "Revisiting a result you " + source.standing, Prompt: trimPrompt(source.prompt)}
	scenes, err := newScenes(b.ctx, b.tx, b.account.ID, 1, b.steering.Avoided(), b.rng)
	if err != nil {
		return card{}, err
	}
	change, moved := rerun(b.rng, scenes[0], p)
	if p != nil {
		c.ProjectID = &p.ID
	}
	// One from outside Studio brings no model of its own.
	model := source.model
	if model == "" {
		model = b.mix.model(b.models, b.learnt.scores, b.rng)
	}
	in := inputs{SourceID: source.id, Model: model, Likes: source.likes(), Params: carried(source.params), References: source.references}
	if moved {
		in.Setting, in.Action = scenes[0].Place, scenes[0].Activity
	}
	*b.draft = writing{kind: b.kind, model: model, change: change, source: source.prompt, origin: source.id, mode: "revisit",
		loras: names(stackOf(in.Params["loras"])), known: b.learnt.loras}
	return withInputs(c, in), nil
}

// changeShare is the share of Existing Work image turns that change an image.
const changeShare = 1. / 3

// continueShareFor is the share of Existing Work clips that extend a liked clip, scaling with the
// account's Long Clips preference so longer videos are built through fresh continuations rather
// than looping rolling windows.
func continueShareFor(longClips string) float64 {
	switch longClips {
	case "off":
		return .1
	case "often":
		return .4
	default:
		return .25
	}
}

// change applies a Library change template to a gallery image: an edit on a model whose card
// edits pictures, with the image as its reference, or else, where the template allows, a
// recreation on the image's own model with its seed and settings. The writer applies the change to
// the image's prompt; without one, the change is named after the prompt.
func (b builder) change() (card, error) {
	if b.kind != "image" || b.provider != store.ProviderRadiance {
		return card{}, nil
	}
	templates, err := library.Templates(b.ctx, b.s.Store, b.account, "change")
	// Dream picks among the templates an administrator has reviewed.
	// Its own draw stands in for Pick for Me.
	templates = slices.DeleteFunc(templates, func(t library.Template) bool { return t.Unreviewed || t.Pick })
	if err != nil || len(templates) == 0 {
		return card{}, err
	}
	bases, err := likedBases(b.ctx, b.tx, b.account.ID, "image", "change", 20, false)
	if bases = b.usable(bases); err != nil {
		return card{}, err
	}
	for _, source := range bases {
		p, err := b.project(source.projectID)
		if err != nil {
			return card{}, err
		}
		allowed := func(model string) bool {
			return p == nil || len(p.Constraints.Models) == 0 || slices.Contains(p.Constraints.Models, model)
		}
		editors := slices.DeleteFunc(slices.Clone(b.models), func(m string) bool { return !b.cards[m].Edit || !allowed(m) })
		recreates := slices.Contains(b.models, source.model) && allowed(source.model)
		for _, i := range b.rng.Perm(len(templates)) {
			template := templates[i]
			in := inputs{SourceID: source.id, Likes: source.likes(), Change: template.Name}
			reason := "Editing an image you " + source.standing + ": "
			switch {
			case len(editors) > 0 && template.Allows("edit"):
				in.Mode, in.Model, in.References = "edit", b.mix.model(editors, b.learnt.scores, b.rng), []int64{source.id}
				if size, ok := source.params["size"]; ok {
					in.Params = map[string]any{"size": size}
				}
			case recreates && template.Allows("recreate"):
				in.Mode, in.Model, in.References, in.Params = "recreate", source.model, source.references, carried(source.params)
				if seed, ok := source.params["seed"]; ok {
					in.Params["seed"] = seed
				}
				reason = "Recreating an image you " + source.standing + ": "
			default:
				continue
			}
			direction, err := template.Direction(b.ctx, b.s.Store, b.account, in.Mode, b.rng)
			if err != nil {
				return card{}, err
			}
			if in.Mode == "recreate" {
				if shape, words := template.Shape(b.cards[in.Model], b.provider); shape.Size != "" {
					in.Params["size"] = shape.Size
					// First, as the writer is shown only the start of a long template.
					direction = words + " " + direction
				}
			}
			c := card{Source: "change", SourceID: &source.id, Reason: reason + template.Name,
				Prompt: trimPrompt(source.prompt) + "\nChange: " + sentence(template.Description)}
			if p != nil {
				c.ProjectID = &p.ID
			}
			*b.draft = writing{kind: b.kind, model: in.Model, change: direction, source: source.prompt, origin: source.id, mode: in.Mode,
				loras: names(stackOf(in.Params["loras"])), known: b.learnt.loras}
			return withInputs(c, in), nil
		}
	}
	return card{}, nil
}

// bridge animates from a liked image to a liked edit of it, on a video model whose
// card starts and ends on a picture; neither picture may have been animated already.
func (b builder) bridge() (card, error) {
	keyframes := b.keyframes()
	if len(keyframes) == 0 {
		return card{}, nil
	}
	// CROSS JOIN keeps the order, as SQLite otherwise walks the account's media for each card.
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,c.source_id,m.prompt,x.prompt,c.project_id FROM dream_cards c CROSS JOIN dream_members dm ON dm.card_id=c.id
		CROSS JOIN media m ON m.id=dm.media_id CROSS JOIN media x ON x.id=c.source_id
		WHERE c.account_id=?1 AND m.account_id=?1 AND c.source='change' AND c.inputs->>'mode'='edit' AND dm.choice='like'
		AND m.deleted_at IS NULL AND m.hidden=0 AND x.deleted_at IS NULL AND m.prompt!=''
		AND `+unanimated("m.id")+` AND `+unanimated("x.id")+`
		ORDER BY random() LIMIT 20`, b.account.ID)
	if err != nil {
		return card{}, err
	}
	type pair struct {
		edit, source         int64
		prompt, sourcePrompt string
		projectID            *int64
	}
	candidates, err := store.Collect(rows, func(rows *sql.Rows) (p pair, err error) {
		return p, rows.Scan(&p.edit, &p.source, &p.prompt, &p.sourcePrompt, &p.projectID)
	})
	if err != nil {
		return card{}, err
	}
	for _, item := range candidates {
		if excluded(item.prompt, b.steering.Phrases()) || excluded(item.sourcePrompt, b.steering.Phrases()) {
			continue
		}
		c, err := b.between(keyframes, item.source, item.edit, item.prompt, item.projectID, "Animating from an image you liked to your liked edit of it")
		if err != nil || c.Prompt != "" {
			return c, err
		}
	}
	return card{}, nil
}

// keyframes are the video models whose card starts and ends on a picture.
func (b builder) keyframes() []string {
	return slices.DeleteFunc(slices.Clone(b.models), func(m string) bool { return !b.cards[m].EndFrame })
}

// between is a clip from one picture to another, whose prompt it starts from, on one of models its
// project allows, or none where it allows none.
func (b builder) between(models []string, start, end int64, prompt string, projectID *int64, reason string) (card, error) {
	p, err := b.project(projectID)
	if err != nil {
		return card{}, err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
	}
	if len(models) == 0 {
		return card{}, nil
	}
	c := card{Source: "animate", SourceID: &end, Reason: reason, Prompt: trimPrompt(prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	c.clip = clipWriting{opening: start, closing: end}
	return withInputs(c, inputs{SourceID: end, Model: b.mix.model(b.drafts(models), b.learnt.scores, b.rng),
		References: []int64{start, end}, Roles: []string{"start", "end"}}), nil
}

// chatShare is how often a clip that would animate a gallery image takes one from a recent chat first.
// Of those, bridgeShare first look for two to join.
const (
	chatShare   = 1. / 3
	bridgeShare = .5
)

// recentChats and recentChat bound the chats a clip continues: how many of the latest, and how lately
// each was updated.
const (
	recentChats = 12
	recentChat  = 14 * 24 * time.Hour
)

// chatted animates an image liked or kept in a recent chat, or joins two of one chat, where the chat
// says what happens (motion.Brief.ChatLed). It makes nothing while Chat is off.
func (b builder) chatted() (card, error) {
	bases, err := b.chatBases()
	if err != nil || len(bases) == 0 {
		return card{}, err
	}
	if b.rng.Float64() < bridgeShare {
		if c, err := b.sequence(bases); err != nil || c.Prompt != "" {
			return c, err
		}
	}
	return b.animating(bases, " in a recent chat")
}

// chatBases are the images of recent chats a clip may start from, the least used first: those liked,
// kept or collected, and never animated.
func (b builder) chatBases() ([]base, error) {
	if b.s == nil || b.s.Chats == nil || b.s.Chats.RecentConversations == nil {
		return nil, nil
	}
	chats, err := b.s.Chats.RecentConversations(b.ctx, b.tx, b.account.ID, time.Now().Add(-recentChat).UnixMilli(), recentChats)
	if err != nil || len(chats) == 0 {
		return nil, err
	}
	ids := make([]string, len(chats))
	for i, c := range chats {
		ids[i] = c.ID
	}
	bases, err := basesIn(b.ctx, b.tx, b.account.ID, "image", "animate", basePool, true, ids)
	return b.usable(slices.DeleteFunc(bases, func(x base) bool { return x.standing == madeStanding })), err
}

// sequence joins an image of a chat to the next one there that carries it on, on a model that starts
// and ends on a picture.
func (b builder) sequence(bases []base) (card, error) {
	keyframes := b.keyframes()
	if len(keyframes) == 0 {
		return card{}, nil
	}
	for _, start := range bases {
		var end base
		for _, x := range bases {
			if x.chat == start.chat && x.id > start.id && (end.id == 0 || x.id < end.id) {
				end = x
			}
		}
		if end.id == 0 || !end.follows(start) {
			continue
		}
		standing := start.standing
		if end.standing != standing {
			standing = "kept"
		}
		c, err := b.between(keyframes, start.id, end.id, end.prompt, start.projectID, "Animating from one image you "+standing+" in a recent chat to the next")
		if err != nil || c.Prompt != "" {
			return c, err
		}
	}
	return card{}, nil
}

// remasterShare is the share of video turns that remaster a liked clip while one qualifies.
const remasterShare = .1

// remaster remakes a liked clip from its own start frame on a model of a stronger tier, or
// one framing it at least remasterScale times larger; never a downgrade. With Draft First, clips
// liked in Dream this past week on a quick model go first, without waiting for a turn.
func (b builder) remaster() (card, error) {
	due := turn(b.kindCount, remasterShare)
	if b.kind != "video" || !due && !b.settings.DraftFirst {
		return card{}, nil
	}
	c, model, err := b.remake(due, 0)
	if c.Prompt != "" {
		*b.draft = writing{source: model, excluded: b.steering.Phrases()}
	}
	return c, err
}

// remake is the remaster of a liked clip and the model that made the clip: of any when due, else of
// one that Draft First remakes at once, or only of the clip named.
//
// A picture is remastered once, whichever of its clips was liked, and not while it rests from a love
// pair or comparison (retakeRest); a draft Draft First remakes at once waits for neither, as its
// remake is the clip they asked for.
func (b builder) remake(due bool, clipID int64) (card, string, error) {
	since := int64(math.MaxInt64)
	if b.settings.DraftFirst {
		since = time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	}
	rested := strconv.FormatInt(time.Now().Add(-retakeRest).UnixMilli(), 10)
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.width,m.height,
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.role ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT json_group_array(r.media_id) FROM job_references r WHERE r.job_id=m.job_id AND r.muted AND r.media_id IS NOT NULL),
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL),
		EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND dm.choice='like' AND c.decided_at>=?2) AS recent,
		`+openingOf("m.job_id")+` IN `+retaken("'love','comparison'", rested)+` AS resting
		FROM media m
		WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!='' AND m.action!='video-edit'
		AND (?3=0 OR m.id=?3) AND EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL)
		AND NOT EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NULL)
		AND (m.verdict='star' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice='like'))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND (c.source_id=m.id AND c.source='remaster'
			OR c.source='remaster' AND EXISTS(SELECT 1 FROM dream_jobs d WHERE d.card_id=c.id AND d.job_id=m.job_id)))
		AND `+openingOf("m.job_id")+` NOT IN `+retaken("'remaster'", "0")+`
		ORDER BY recent DESC,resting,m.verdict='star' DESC,random() LIMIT 100`, b.account.ID, since, clipID)
	if err != nil {
		return card{}, "", err
	}
	type clip struct {
		id            int64
		prompt, model string
		width, height int
		refs          []int64
		roles         []string
		muted         []int64
		projectID     *int64
		recent        bool
		resting       bool
	}
	clips, err := store.Collect(rows, func(rows *sql.Rows) (clip, error) {
		var c clip
		var refs, roles, muted []byte
		err := rows.Scan(&c.id, &c.prompt, &c.model, &c.width, &c.height, &refs, &roles, &muted, &c.projectID, &c.recent, &c.resting)
		_ = json.Unmarshal(refs, &c.refs)
		_ = json.Unmarshal(roles, &c.roles)
		_ = json.Unmarshal(muted, &c.muted)
		return c, err
	})
	if err != nil {
		return card{}, "", err
	}
	for _, clip := range clips {
		if draft := clip.recent && b.shapes[clip.model].quick; excluded(clip.prompt, b.steering.Phrases()) || !draft && (!due || clip.resting) {
			continue
		}
		p, err := b.project(clip.projectID)
		if err != nil {
			return card{}, "", err
		}
		source, known := b.shapes[clip.model]
		needsEnd := slices.Contains(clip.roles, "end")
		var target string
		for _, model := range b.models {
			if model == clip.model || (p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, model)) {
				continue
			}
			if b.provider == store.ProviderRadiance && (!b.cards[model].StartFrame || (needsEnd && !b.cards[model].EndFrame)) {
				continue
			}
			if b.shapes[model].remasters(source, known, clip.width, clip.height) {
				target = model
				break
			}
		}
		if target == "" {
			continue
		}
		c := card{Source: "remaster", SourceID: &clip.id, Reason: "Remastering a clip you liked on " + b.names[target], Prompt: trimPrompt(clip.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return withInputs(c, inputs{SourceID: clip.id, Model: target, References: clip.refs, Roles: clip.roles, Muted: clip.muted}), clip.model, nil
	}
	return card{}, "", nil
}

// continuation continues a clip kept or liked in Dream this past week until it reaches Target
// Length.
func (b builder) continuation() (card, error) {
	if b.kind != "video" || b.settings.TargetLength == 0 {
		return card{}, nil
	}
	return b.extend(b.settings.TargetLength)
}

// pacedContinuation is a continuation unless the latest clip was one, so a run of kept clips never
// holds back the pictures no clip was made from.
func (b builder) pacedContinuation() (card, error) {
	if b.kind != "video" {
		return card{}, nil
	}
	var latest string
	err := b.tx.QueryRowContext(b.ctx, `SELECT source FROM dream_cards WHERE account_id=? AND kind='video' AND source!='love' AND status NOT IN ('withdrawn','failed')
		ORDER BY id DESC LIMIT 1`, b.account.ID).Scan(&latest)
	if err != nil && !errors.Is(err, sql.ErrNoRows) || latest == "extend" {
		return card{}, err
	}
	return b.continuation()
}

// extend continues a liked clip from its last frame on its own model with its LoRAs and
// size, once per clip and never one already extended. With a target it takes only clips kept or
// liked in Dream this past week that are shorter than target seconds, an extension holding the clip
// it continues; with autoLength, only such clips that aren't continuations themselves.
func (b builder) extend(target int) (card, error) {
	// A liked draft is remade instead, and that remake continued once liked.
	drafts := target != 0 && b.settings.DraftFirst
	var since int64
	if target != 0 {
		since = time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	}
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.settings,
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND m.origin NOT IN ('upload','share','import','civitai','reddit') AND m.action!='video-edit'
		AND (m.verdict='star' AND ?2=0 OR EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			WHERE dm.media_id=m.id AND (dm.choice='like' OR ?2>0 AND dm.choice='keep') AND coalesce(c.decided_at,0)>=?2))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='extend')
		AND NOT EXISTS(SELECT 1 FROM media e WHERE e.parent_id=m.id AND e.action='extend' AND e.deleted_at IS NULL)
		AND (?3=0 OR m.action!='extend') AND (?4<=0 OR m.duration<?4)
		AND (NOT ?5 OR NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='remaster' AND c.status NOT IN ('failed','withdrawn')))
		ORDER BY m.verdict='star' DESC,random() LIMIT 20`, b.account.ID, since, target == autoLength, target, drafts)
	if err != nil {
		return card{}, err
	}
	clips, err := store.Collect(rows, func(rows *sql.Rows) (base, error) {
		var clip base
		var settings []byte
		err := rows.Scan(&clip.id, &clip.prompt, &clip.model, &settings, &clip.projectID)
		clip.params = requestOf(settings, "video")
		return clip, err
	})
	if err != nil {
		return card{}, err
	}
	for _, clip := range clips {
		if excluded(clip.prompt, b.steering.Phrases()) || !slices.Contains(b.models, clip.model) {
			continue
		}
		if b.provider == store.ProviderRadiance && !b.cards[clip.model].StartFrame {
			continue
		}
		if drafts {
			if remade, _, err := b.remake(false, clip.id); err != nil {
				return card{}, err
			} else if remade.Prompt != "" {
				continue
			}
		}
		p, err := b.project(clip.projectID)
		if err != nil {
			return card{}, err
		}
		if p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, clip.model) {
			continue
		}
		reason := "Extending a clip you liked"
		if target > 0 {
			reason = fmt.Sprintf("Continuing a clip you kept to %d seconds", target)
		}
		c := card{Source: "extend", SourceID: &clip.id, Reason: reason, Prompt: trimPrompt(clip.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		c.clip = clipWriting{opening: clip.id}
		return withInputs(c, inputs{SourceID: clip.id, Model: clip.model, Params: carried(clip.params)}), nil
	}
	return card{}, nil
}

// modifierShare of the clips animated without a project's theme try a ticked Animate modifier.
const modifierShare = .25

// modifiers are the Animate modifiers the account ticked.
func (s *service) modifiers(ctx context.Context, a store.Account) ([]library.Template, error) {
	p, err := s.Store.Preferences(ctx, a.ID)
	if err != nil || p.Modifiers == nil {
		return nil, err
	}
	styles, err := library.Templates(ctx, s.Store, a, "animate")
	var out []library.Template
	for _, t := range styles {
		if t.Modifier && slices.Contains(*p.Modifiers, t.ID) {
			out = append(out, t)
		}
	}
	return out, err
}

// animate turns a gallery image into a clip, with its project's animation theme, on a
// video model its project allows, another than usual while exploring; an image whose project allows none is left. Without a writer the
// clip keeps the image's prompt and the theme's video line.
func (b builder) animate() (card, error) {
	c, err := b.animated(20)
	if err == nil && c.Prompt == "" {
		// The latest may all be images Taste or their project rules out, while older ones aren't.
		c, err = b.animated(-1)
	}
	return c, err
}

// animated is animate's clip from limit of the images it may animate, or all of them for -1.
func (b builder) animated(limit int) (card, error) {
	bases, err := likedBases(b.ctx, b.tx, b.account.ID, "image", "animate", limit, true)
	if err != nil {
		return card{}, err
	}
	return b.animating(b.usable(bases), "")
}

// animating is a clip of the first of bases that can be animated, whose reason says where they are from.
func (b builder) animating(bases []base, from string) (card, error) {
	for _, source := range bases {
		p, err := b.project(source.projectID)
		if err != nil {
			return card{}, err
		}
		// Only a model that starts from a picture can animate one.
		models := slices.DeleteFunc(slices.Clone(b.models), func(m string) bool { return !b.cards[m].StartFrame })
		if len(models) == 0 {
			return card{}, nil
		}
		prompt := trimPrompt(source.prompt)
		var theme library.Template
		if p != nil {
			if len(p.Constraints.Models) > 0 {
				models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
				if len(models) == 0 {
					continue
				}
			}
			if p.AnimationTheme != "" {
				if theme, err = b.theme(p.AnimationTheme); err != nil {
					return card{}, err
				}
				if theme.Video != "" {
					prompt = trimPrompt(prompt + "\n" + theme.Video)
				}
			}
		}
		c := card{Source: "animate", SourceID: &source.id, Reason: "Animating an image you " + source.standing + from, Prompt: prompt}
		if p != nil {
			c.ProjectID = &p.ID
		}
		c.clip = clipWriting{opening: source.id, theme: theme.Instruction}
		c.clip.decided, c.clip.talk = theme.Decides()
		in := inputs{SourceID: source.id, Model: b.mix.model(b.drafts(models), b.learnt.scores, b.rng), References: []int64{source.id}}
		if b.exploring {
			if other := b.mix.explore(models, in.Model, b.settings.Exploration, b.rng); other != "" {
				in.Model = other
				c.Reason += ": " + b.trying(other)
			}
		}
		// A clip without a project's theme sometimes tries a modifier ticked in the Animate menu.
		fitting := slices.DeleteFunc(slices.Clone(b.modifiers), func(t library.Template) bool { return !t.Suits(b.cards[in.Model]) })
		if theme.Instruction == "" && len(fitting) > 0 && b.rng.Float64() < modifierShare {
			modifier := fitting[b.rng.IntN(len(fitting))]
			c.clip.modifier = modifier.Instruction
			c.clip.decided, c.clip.talk = modifier.Decides()
		}
		params := map[string]any{}
		if b.exploring && b.mix.lessLiked(in.Model) {
			c.clip.approach = lessLikedApproach
		}
		if b.steering.TraitLean("loras") >= 1 && (p == nil || !p.Constraints.NoLoRAs) {
			fitting := slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), func(name string) bool {
				return p != nil && !p.Constraints.allows(name) || b.learnt.loras.Conflict(nil, name, prompt) != ""
			})
			// LoRAs are offered to the motion writer rather than bolted onto the image blindly. What
			// comparisons taught steers the clip only while Dream's taste is on, and an experiment on a
			// less liked model chooses its own.
			var offered []lora
			if c.clip.approach != "" {
				offered = b.experiment(in.Model, fitting, params)
			} else {
				if b.steering.On {
					prefer(params, in.Model, fitting, b.learnt, b.rng.Float64(), b.mix, b.rng)
				}
				offered = b.offer(in.Model, fitting, stackOf(params["loras"]))
				delete(params, "loras")
			}
			if len(offered) > 0 {
				c.clip.offered, c.clip.known = offered, b.learnt.loras
			}
		}
		if len(params) > 0 {
			in.Params = params
		}
		return withInputs(c, in), nil
	}
	return card{}, nil
}

// shape is what a model's defaults say of it: its speed tier and frame.
type shape struct {
	rank          int
	width, height int
	// quick is a Fast model, which Draft First drafts on. distilled is one run at the steps it was
	// trained for (queue.Capabilities.Distilled): Dream never changes its guidance.
	quick, distilled bool
}

// remasterScale is the least a remaster's frame grows its source's pixels on a model of the same tier.
const remasterScale = 1.25

// remasters reports whether this model remakes a clip from a model of shape source (known when
// that model is still configured) at width×height: never a weaker tier or a smaller frame, and
// either a stronger tier or at least remasterScale times the pixels.
func (target shape) remasters(source shape, known bool, width, height int) bool {
	if width <= 0 || height <= 0 || target.width <= 0 {
		return false
	}
	scale := float64(target.width*target.height) / float64(width*height)
	rank := 2
	if known {
		rank = source.rank
	}
	return target.rank >= rank && scale >= 1 && (target.rank > rank || scale >= remasterScale)
}

// fuller reports whether another of models could remake in full a clip that model, a quick one, made.
func (b builder) fuller(model string, models []string) bool {
	quick := b.shapes[model]
	return quick.quick && slices.ContainsFunc(models, func(m string) bool {
		return m != model && b.cards[m].StartFrame && b.shapes[m].remasters(quick, true, quick.width, quick.height)
	})
}

// drafts are the models a clip from a picture is drawn on: with Draft First, the quick ones a fuller
// one could remake, where there are any.
func (b builder) drafts(models []string) []string {
	if b.settings.DraftFirst {
		if quick := slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !b.fuller(m, models) }); len(quick) > 0 {
			return quick
		}
	}
	return models
}

// cardActions are what a card's results do to its source.
var cardActions = map[string]string{"animate": "animate", "extend": "extend", "remaster": "recreate"}

// shapes reads each model's tier and frame from its defaults, the frame from its card where the
// defaults name none. cards are the Radiance models' capabilities, none for a cloud provider.
func (s *service) shapes(ctx context.Context, a store.Account, kind string, provider store.Provider, models []string, cards map[string]queue.Capabilities) map[string]shape {
	out := map[string]shape{}
	for _, model := range models {
		prepared, err := s.Queue.Prepare(ctx, a, store.Job{Kind: kind, Provider: provider, Model: model, Request: json.RawMessage(`{"prompt":"x"}`)})
		if err != nil {
			continue
		}
		var params map[string]any
		_ = json.Unmarshal(prepared.Request, &params)
		steps, _ := number(params["num_inference_steps"])
		size, _ := params["size"].(string)
		width, height := radiance.Size(cmp.Or(size, cards[model].DefaultSize))
		rank := slices.Index(queue.Tiers, cards[model].Tier(int(steps)))
		out[model] = shape{rank: rank, width: width, height: height,
			quick: cards[model].Speed == store.SpeedFast, distilled: cards[model].Distilled(int(steps))}
	}
	return out
}
