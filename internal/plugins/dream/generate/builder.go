package generate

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

	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// theme finds a project's Animate theme, stored by its ID or its writer instruction; an unknown
// one is a writer instruction of its own.
func (b builder) theme(theme string) (templates.Template, error) {
	themes, err := templates.List(b.ctx, b.s.Store, b.account, "animate")
	if err != nil {
		return templates.Template{}, err
	}
	for _, style := range themes {
		if style.ID == theme || style.Instruction == theme && !style.Pick {
			// A modifier only adjusts a theme, so it gives a project none.
			if style.Modifier {
				return templates.Template{}, nil
			}
			style.Instruction, err = style.Direction(b.ctx, b.s.Store, b.account, "", b.rng)
			return style, err
		}
	}
	if strings.HasPrefix(theme, "animate:") {
		// A retired or disabled built-in template ID shouldn't be sent verbatim as a motion instruction.
		return templates.Template{}, nil
	}
	return templates.Template{Instruction: theme}, nil
}

// builder drafts one new card for an account inside the proposing read.
type builder struct {
	s        *Service
	tx       *sql.Tx
	ctx      context.Context
	account  accounts.Account
	settings wire.Personal
	kind     string
	provider provenance.Provider
	models   []string
	// cloud are the cloud models a Radiance kind's new ideas may take a turn on.
	cloud []string
	// cards are the Radiance models' capabilities, and names what a card's reason calls each model.
	cards     map[string]capability.Set
	names     map[string]string
	available int
	prompts   []taste.Liked
	// modifiers are the Animate modifiers the account ticked.
	modifiers []templates.Template
	catalogue map[string][]string
	// listed is the catalogue with the LoRAs only a recipe may bring, such as speed ones.
	listed    map[string][]string
	shapes    map[string]requests.Shape
	learnt    learn.Learnt
	steering  taste.Steering
	count     int
	kindCount int
	// dropSteers is set when More Like This's result names a Taste exclusion.
	dropSteers *bool
	mix        learn.Mix
	rng        *rand.Rand
	// exploring has animate try another model, whatever Draft First would draft on.
	exploring bool
	// draft is what a new idea's writer is given.
	draft *writer.Writing
}

// Unwanted reports whether any prompt a card would run names what the account's Taste never includes.
func Unwanted(c wire.Card, never []string) bool {
	var in wire.Inputs
	_ = json.Unmarshal(c.Inputs, &in)
	return slices.ContainsFunc(append(in.Prompts, c.Prompt), func(prompt string) bool { return core.Excluded(prompt, never) })
}

// usable keeps the sources new work may build on: none whose prompt, caption or tags name a Taste
// exclusion and, while Dream's taste is off, only results liked in Dream rather than in the gallery. While Dream's
// taste is on, sources naming an explicit disliked word or tag are skipped unless none would
// remain.
func (b builder) usable(bases []learn.Base) []learn.Base {
	bases = slices.DeleteFunc(bases, func(x learn.Base) bool {
		return core.Excluded(strings.Join(append([]string{x.Prompt, x.Caption}, x.Tags...), "\n"), b.steering.Phrases()) || (!b.steering.On && !x.DreamLiked)
	})
	disliked := writer.SoftDislikes(b.steering)
	if len(disliked) == 0 || len(bases) == 0 {
		return bases
	}
	if preferred := slices.DeleteFunc(slices.Clone(bases), func(x learn.Base) bool {
		return core.Excluded(x.Prompt, disliked)
	}); len(preferred) > 0 {
		return preferred
	}
	return bases
}

// savedSites are the outside sites whose imports may start new work without a like.
func (b builder) savedSites() []string {
	if b.s == nil {
		return nil
	}
	return b.s.SavedSites(b.settings)
}

// finish fills in what every card has, before it's written.
func (b builder) finish(c *wire.Card) {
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
		c.Clip.Excluded = b.steering.Phrases()
		var notes []taste.Note
		if b.steering.On {
			notes, _ = b.s.Taste().Notes(b.ctx, b.tx, b.account.ID, writer.ShownNotes)
		}
		c.Clip.Taste = writer.ClipTasteLines(b.steering, b.rng, notes)
		c.Clip.Avoided = writer.SoftDislikes(b.steering)
		if c.ProjectID != nil {
			if p, err := b.project(c.ProjectID); err == nil && p != nil {
				// A clip that opens on a picture keeps whoever it shows.
				if c.Clip.Opening == 0 && c.Source == "project" {
					p.Brief.Cast, _ = projects.CastLines(b.ctx, b.tx, b.account.ID, p.Cast)
				}
				c.Clip.Context = p.Context()
			}
		}
	}
	if len(c.Inputs) == 0 {
		c.Inputs = json.RawMessage("{}")
	}
}

// trying is why a card runs on a model exploring drew.
func (b builder) trying(model string) string {
	name := cmp.Or(b.names[model], modelnames.FromID(model))
	switch {
	case b.mix.IsNew(model):
		return "Testing " + name + ", a newer model"
	case b.mix.LessLiked(model):
		return "Giving " + name + " another try"
	}
	return "Exploring " + name
}

// lessLikedApproach is what the writer is told of a model whose results the person has liked less.
const lessLikedApproach = "Results from this model have been liked less so far, so change the approach: lean into its prompting guide and what it does best, and try a fresh subject, style and way of wording it instead of the usual ones."

// experiment runs a less liked model, by turns drawn evenly, as it is or at the guidance a third up or down
// within its card's range.
func (b builder) experiment(model string, params map[string]any) {
	guidance := b.learnt.Guidance[model]
	if guidance <= 1 || b.learnt.Distilled[model] || b.rng.IntN(2) == 0 {
		return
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

// source is the liked result a taste idea's basis came from, with its model and settings; empty
// for a basis that is no liked prompt of theirs.
func (b builder) source(basis string) (learn.Base, error) {
	i := slices.IndexFunc(b.prompts, func(l taste.Liked) bool { return l.Prompt == basis })
	if i < 0 || b.prompts[i].ID == 0 {
		return learn.Base{}, nil
	}
	return learn.BaseOf(b.ctx, b.tx, b.account.ID, b.prompts[i].ID, b.kind)
}

// newConcept is what an idea explores when it tries neither another model nor a LoRA.
const newConcept = "a new concept"

// basis is the like a taste idea builds on: of those none of Dream's standing cards built on, the one
// least like what it lately made (leastFollowed), or once each was, of those built on least the one left
// longest, so ideas go round everything they like.
func (b builder) basis() (taste.Liked, error) {
	type use struct {
		prompt      string
		times, last int64
	}
	// A new concept or a project's idea lists liked prompts its writer only saw.
	rows, err := b.tx.QueryContext(b.ctx, `SELECT coalesce(c.inputs->>'$.likes[0]',m.prompt) AS basis,count(*),max(c.id) FROM dream_cards c LEFT JOIN media m ON m.id=c.source_id
		WHERE c.account_id=? AND c.source NOT IN ('explore','project','character','love','saved') AND c.status NOT IN ('withdrawn','failed') AND basis IS NOT NULL GROUP BY basis`, b.account.ID)
	if err != nil {
		return taste.Liked{}, err
	}
	all, err := database.Collect(rows, func(rows *sql.Rows) (u use, err error) { return u, rows.Scan(&u.prompt, &u.times, &u.last) })
	if err != nil {
		return taste.Liked{}, err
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
		return least, nil
	}
	next, err := b.leastFollowed(unused, 1)
	if err != nil {
		return taste.Liked{}, err
	}
	return next[0], nil
}

// reach draws one of n liked prompts, best liked first: half the time from the likedPool best, else
// from them all.
func (b builder) reach(n int) int {
	if b.rng.IntN(2) == 0 {
		n = min(n, likedPool)
	}
	return b.rng.IntN(n)
}

// offeredLoRAs is how many LoRAs a writer is offered.
const offeredLoRAs = 3

// fitting are those of a model's LoRAs a card may load with its prompt so far, within its project's limits.
func (b builder) fitting(p *wire.Project, names []string, prompt string) []string {
	return slices.DeleteFunc(slices.Clone(names), func(name string) bool {
		return p != nil && !p.Constraints.Allows(name) || b.learnt.LoRAs.Conflict(nil, name, prompt) != ""
	})
}

// preferred is the one of a project's preferred LoRAs its card loads: of those that fit, the one that has waited
// longest. They were chosen for the project, so one is on its every card and none rests; nil where none fits.
func (b builder) preferred(p *wire.Project, model, prompt string) []wire.LoRA {
	if p == nil {
		return nil
	}
	names := b.fitting(p, p.Brief.LoRAs, prompt)
	names = slices.DeleteFunc(names, func(name string) bool { return !slices.Contains(b.listed[model], name) })
	if len(names) == 0 {
		return nil
	}
	return []wire.LoRA{b.learnt.Favoured(b.mix.LongestWaiting(names))}
}

// offer is the LoRAs of those that fit a card whose turn it is (learn.Mix.NextLoRAs), each at the strength
// comparisons favour, for its writer to load where one suits the idea; none where the card isn't a LoRA's.
func (b builder) offer(fitting []string) []wire.LoRA {
	if !b.mix.TakesLoRA(b.steering.TraitLean("loras")) {
		return nil
	}
	var out []wire.LoRA
	for _, name := range b.mix.NextLoRAs(fitting, offeredLoRAs, b.rng) {
		out = append(out, b.learnt.Favoured(name))
	}
	// In no order, so a writer that takes the first passes none over for good.
	b.rng.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}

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
	if b.provider != provenance.ProviderRadiance || own.Width <= 0 || own.Height <= 0 {
		return
	}
	name := func(ratio float64) string { return strconv.FormatFloat(math.Round(ratio*100)/100, 'f', -1, 64) }
	ratios := []float64{float64(own.Width) / float64(own.Height), 3. / 2, 2. / 3}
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
	if name(ratio) == name(float64(own.Width)/float64(own.Height)) && area == own.Width*own.Height {
		return
	}
	if b.kind == "video" && area == own.Width*own.Height {
		params["target"] = map[string]string{"aspect_ratio": requests.AspectRatio(ratio)}
		return
	}
	if size := b.cards[model].Fit(ratio, area); size != fmt.Sprintf("%dx%d", own.Width, own.Height) {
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
	area := own.Width * own.Height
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

// Liked are the liked prompts a new idea's writer sees, with their rendered captions, drawn
// afresh from all the account's liked, its best liked more often (reach), so no idea works through
// them all: likedPrompts of them. A taste idea's basis always comes first.
func (b builder) liked(basis string) []taste.Liked {
	n := min(len(b.prompts), likedPrompts[0]+b.rng.IntN(likedPrompts[1]-likedPrompts[0]+1))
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

// likedPool is how many of the best liked prompts new ideas draw from half the time.
const likedPool = 200

// Project reads a card source's project while it is active; nil without one.
func (b builder) project(id *int64) (*wire.Project, error) {
	if id == nil {
		return nil, nil
	}
	p, err := projects.GetProject(b.ctx, b.tx, b.account.ID, *id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && p.Archived {
		return nil, nil
	}
	return &p, err
}

// fuller reports whether another of models could remake in full a clip that model, a quick one, made.
func (b builder) fuller(model string, models []string) bool {
	quick := b.shapes[model]
	return quick.Quick && slices.ContainsFunc(models, func(m string) bool {
		return m != model && b.cards[m].StartFrame && b.shapes[m].Remasters(quick, true, quick.Width, quick.Height)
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
