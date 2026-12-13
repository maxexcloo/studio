package dream

import (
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

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var (
	errNothing = errors.New("No Dream card fits today's allowance")
	errLimits  = errors.New("No configured Dream model meets the project's limits")
	errSource  = errors.New("Dream couldn't read the last frame of the clip to continue")
)

// inputs is what a card was made from, kept as its Why and read again when its jobs are built.
type inputs struct {
	Project    string   `json:"project,omitempty"`
	Likes      []string `json:"likes,omitempty"`
	Styles     string   `json:"styles,omitempty"`
	Person     string   `json:"person,omitempty"`
	Sides      []side   `json:"sides,omitempty"`
	Prompts    []string `json:"prompts,omitempty"`
	Model      string   `json:"model,omitempty"`
	References []int64  `json:"referenceIds,omitempty"`
	Steered    int64    `json:"steeredBy,omitempty"`
	SourceID   int64    `json:"sourceMedia,omitempty"`
	// Params are request settings every member keeps, such as a source's LoRAs and size.
	Params map[string]any `json:"params,omitempty"`
	Series string         `json:"series,omitempty"`
	// Change names the Library change template a change card applies, and Mode whether it edits
	// the image itself or recreates it with the source's seed.
	Change string `json:"change,omitempty"`
	Mode   string `json:"mode,omitempty"`
	// Roles are the references' roles, in order; without one a reference takes its kind's default.
	Roles []string `json:"referenceRoles,omitempty"`
}

// side is one variant of a comparison: same idea and seed, one setting changed.
type side struct {
	Label  string         `json:"label"`
	Model  string         `json:"model,omitempty"`
	Params map[string]any `json:"params,omitempty"`
}

var subjects = []string{
	"an observatory above a sea of clouds in blue twilight",
	"a ceramic market after rain, reflected in the cobblestones",
	"an abandoned railway reclaimed by yellow wildflowers",
	"an alpine lake beneath shifting ribbons of dawn light",
	"the silhouette of a lighthouse in wind-driven sea spray",
	"a sunlit courtyard of terracotta, climbing vines and patterned shadows",
	"a small boat drifting through bioluminescent coastal water",
	"a desert rock arch at dusk, under the first bright stars",
}

var framing = []string{
	"a wide composition with a clear foreground",
	"an off-center subject and generous negative space",
	"a close composition with a tactile texture",
}
var lighting = []string{"soft diffused light", "a warm rim light", "cool reflected light", "long directional shadows"}

const seriesLength = 4

// motions direct Dream's clips without a theme in the video models' terms, taking turns between
// an action beat, a cut sequence, a camera piece, a twist and a line of dialogue.
var motions = []string{
	"The main subject launches into one bold action with what is around it, a handheld tracking shot running with it; the camera cuts to a low-angle close-up as it lands, with the sounds of effort and impact.",
	"The main subject begins an action in the opening framing; the camera cuts to an extreme close-up of the hands or object at the heart of it, then to a wide shot as it pays off, with the sounds of each moment.",
	"The camera arcs around the main subject at slow speed as it continues what it is doing, then cranes up and pulls out to reveal the whole place, the ambience swelling as the shot settles.",
	"A sudden sound from just out of frame interrupts the moment; the main subject snaps its head toward it, the camera whip pans after its look, then cuts back to a close-up of its reaction.",
	"If a person is in the frame, they say one short, natural line to someone just out of frame, and the camera cuts to a close-up of the reply and their reaction; otherwise the place answers with a sound and the camera pushes in on what made it.",
}

func (b builder) motion() string { return motions[b.kindCount%len(motions)] }

// themeMotion is an Animate theme's video line, for a project that stores the theme by its ID or
// its writer instruction. The instruction itself speaks to a writer, never to a video model, so a
// theme without a video line takes the usual turn.
func (b builder) themeMotion(theme string) (string, error) {
	themes, err := library.Styles(b.ctx, b.s.Store, b.account, "animate")
	if err != nil {
		return "", err
	}
	for _, style := range themes {
		if (style.ID == theme || style.Instruction == theme) && style.Video != "" {
			return style.Video, nil
		}
	}
	return b.motion(), nil
}

// category is the deck mix group a card's source belongs to.
func category(source string) string {
	switch source {
	case "comparison":
		return "comparison"
	case "revisit", "series", "remaster", "animate", "extend", "change":
		return "existing"
	case "love":
		return ""
	}
	return "new"
}

// deckOrder lists the mix categories furthest below their share of the recent deck first.
func deckOrder(counts map[string]int, p personal) []string {
	mix := map[string]int{"new": p.MixNew, "comparison": p.MixComparisons, "existing": p.MixExisting}
	sum := float64(p.MixNew + p.MixComparisons + p.MixExisting)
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

// exploreShare is how often new ideas explore. Adaptive follows how well explored ideas keep
// against learnt ones; Familiar and Adventurous lean to either side.
func exploreShare(ctx context.Context, tx *sql.Tx, account int64, bias string) (float64, error) {
	const start, low, high = .3, .1, .6
	rates := map[bool][2]float64{}
	rows, err := tx.QueryContext(ctx, `SELECT c.source='explore',
		count(CASE WHEN EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice IN ('keep','like')) THEN 1 END),count(*)
		FROM (SELECT * FROM dream_cards WHERE account_id=? AND status='decided' AND source IN ('explore','taste','project','steer')
		AND (pass_reason='' OR pass_reason IN ('taste','skip')) ORDER BY id DESC LIMIT 200) c GROUP BY 1`, account)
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
	adaptive := min(high, max(low, start*rate(true)/rate(false)))
	switch bias {
	case "familiar":
		return (adaptive + low) / 2, rows.Err()
	case "adventurous":
		return (adaptive + high) / 2, rows.Err()
	}
	return adaptive, rows.Err()
}

func (s *service) propose(ctx context.Context, a store.Account, state accountState, kind string, provider store.Provider, models, cloud []string,
	cards map[string]queue.Capabilities, available int, catalogue map[string][]string, families map[string]string, shapes map[string]shape, lean leaning, full func(source string) bool) (card, error) {
	prompts, err := taste.Inspiration(ctx, s.Store, a.ID, "dream")
	if err != nil {
		return card{}, err
	}
	fixed := map[string]bool{}
	for model, sh := range shapes {
		fixed[model] = sh.fixedSteps
	}
	// The card is drafted in a read, which may take a while over a large gallery, and written
	// afterwards only if Dream's state hasn't changed meanwhile.
	var c card
	var dropSteers bool
	var draft writing
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		current, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if current.Paused || current.Version != state.Version {
			return errConflict
		}
		b := builder{s: s, tx: tx, ctx: ctx, account: a, settings: current.Effective, kind: kind, provider: provider,
			models: models, cloud: cloud, cards: cards, available: available, prompts: prompts, catalogue: catalogue, shapes: shapes, steering: lean.steering,
			learnt: learnt{families: families, fixedSteps: fixed}, dropSteers: &dropSteers, draft: &draft,
			rng: rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))}
		if err := tx.QueryRowContext(ctx, `SELECT count(*),count(CASE kind WHEN ? THEN 1 END) FROM dream_cards WHERE account_id=?`, kind, a.ID).
			Scan(&b.count, &b.kindCount); err != nil {
			return err
		}
		if b.learnt.scores, err = axisScores(ctx, tx, a.ID); err != nil {
			return err
		}
		if b.learnt.subjects, err = subjectRecords(ctx, tx, a.ID); err != nil {
			return err
		}
		if b.learnt.loras, err = s.readLoRAs(ctx, tx); err != nil {
			return err
		}
		if b.mix, err = readMix(ctx, tx, a.ID, kind); err != nil {
			return err
		}
		b.mix.lean = lean
		// More Like This, series, continuations and remasters take their turns before the mix
		// while the feed has room. A mix category with no room is skipped.
		for _, first := range []func() (card, error){b.steered, b.series, b.continuation, b.remaster} {
			if full("") {
				break
			}
			if c, err = first(); err != nil {
				return err
			}
			if c.Prompt != "" {
				b.finish(&c)
				return nil
			}
		}
		counts := map[string]int{}
		rows, err := tx.QueryContext(ctx, `SELECT source FROM dream_cards WHERE account_id=? AND status!='withdrawn' ORDER BY id DESC LIMIT 50`, a.ID)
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
		for _, group := range deckOrder(counts, current.Effective) {
			if full(group) {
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
			if c.Prompt != "" && c.Members <= available {
				if c.Source == "change" {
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
		return errNothing
	})
	if err != nil {
		return card{}, err
	}
	// The writer runs between the read and the write, before the card claims a model.
	if draft.change != "" {
		s.writeChange(ctx, a, &c, draft)
	} else if draft.template != "" {
		s.writeIdea(ctx, a, &c, draft)
	}
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		current, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if current.Paused || current.Version != state.Version {
			return errConflict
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
	// cards are the Radiance models' capabilities.
	cards     map[string]queue.Capabilities
	available int
	prompts   []string
	catalogue map[string][]string
	shapes    map[string]shape
	learnt    learnt
	steering  taste.Steering
	count     int
	kindCount int
	// dropSteers is set when More Like This's result names a Taste exclusion.
	dropSteers *bool
	mix        mix
	rng        *rand.Rand
	// draft is what a new idea's writer is given.
	draft *writing
}

// excluded reports whether a prompt names a word or tag the account's Taste never includes.
func excluded(prompt string, never []string) bool {
	lower := strings.ToLower(prompt)
	return slices.ContainsFunc(never, func(e string) bool { return strings.Contains(lower, strings.ToLower(e)) })
}

// usable keeps the sources new work may build on: none naming a Taste exclusion and, while
// Dream's taste is off, only results kept in Dream rather than liked in the gallery.
func (b builder) usable(bases []base) []base {
	return slices.DeleteFunc(bases, func(x base) bool {
		return excluded(x.prompt, b.steering.Phrases()) || (!b.steering.On && !x.dreamKept)
	})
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
	if b.kind == "video" && c.Source != "animate" && c.Source != "remaster" && c.Source != "extend" {
		c.Prompt += " " + b.motion()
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
	c := card{Source: "steer", SourceID: &mediaID, Reason: "More like a result you kept",
		Prompt: trimPrompt(prompt) + "\nExplore a fresh take on this idea with " + framing[b.count%len(framing)] + "."}
	return withInputs(c, inputs{Steered: cardID, SourceID: mediaID, Model: model, Likes: []string{prompt}}), nil
}

// idea is a new idea: a project's brief, a prompt learnt from the account's likes, or exploration,
// on a model drawn from the mix. Exploring takes turns over trying another model, an untried LoRA
// and a new concept alone.
func (b builder) idea() (card, error) {
	share, err := exploreShare(b.ctx, b.tx, b.account.ID, b.settings.Exploration)
	if err != nil {
		return card{}, err
	}
	exploring := turn(b.count, share)
	if !exploring && b.count%2 == 0 {
		p, err := enabledProject(b.ctx, b.tx, b.account.ID)
		if err != nil {
			return card{}, err
		}
		if p.ID != 0 {
			return b.projectIdea(p)
		}
	}
	in := inputs{Model: b.mix.model(b.models, b.learnt.scores, b.rng)}
	// A turn on a cloud model or featuring a character keeps its model while exploring.
	onCloud := len(b.cloud) > 0 && turn(b.count, cloudShare)
	if onCloud {
		in.Model = b.mix.model(b.cloud, b.learnt.scores, b.rng)
	}
	var person string
	if !onCloud && turn(b.count+characterOffset, characterShare) {
		var err error
		if person, err = b.character(&in); err != nil {
			return card{}, err
		}
	}
	fixedModel := onCloud || person != ""
	params := map[string]any{}
	var c card
	// reason replaces the card's reason once the writer replaces a template's subject.
	var reason string
	var concept, aim string
	if len(b.prompts) > 0 && !exploring {
		like := b.prompts[b.count%len(b.prompts)]
		c = card{Source: "taste", Reason: "Learnt from your ratings",
			Prompt: trimPrompt(like) + "\nTry " + framing[b.count%len(framing)] + "."}
		in.Likes = []string{like}
	} else {
		index := b.count
		subject := subjects[index%len(subjects)]
		frame := framing[(index/len(subjects))%len(framing)]
		light := lighting[(index/(len(subjects)*len(framing)))%len(lighting)]
		c = card{Source: "explore", Reason: "Exploring " + subject,
			Prompt: "Create a scene of " + subject + " with " + frame + " and " + light + "."}
		var open []string
		other := b.mix.explore(b.models, in.Model, b.rng)
		if other != "" && !fixedModel {
			open = append(open, "model")
		}
		var fresh string
		if b.kind == "image" && !onCloud {
			fitting := slices.DeleteFunc(slices.Clone(b.catalogue[in.Model]), func(name string) bool {
				return b.learnt.loras.Conflict(nil, name, "", b.learnt.families[in.Model]) != ""
			})
			if fresh = b.mix.untried(fitting, b.rng); fresh != "" {
				open = append(open, "lora")
			}
		}
		concept = c.Prompt
		switch append(open, "prompt")[b.mix.explored%(len(open)+1)] {
		case "model":
			in.Model, c.Reason, aim = other, "Exploring another model", "another model, so show what it does well"
		case "lora":
			params["loras"], c.Reason, aim = []lora{{Name: fresh, Weight: 1}}, "Trying the "+fresh+" LoRA", "the "+fresh+" LoRA"
		default:
			reason, aim = "Exploring a new concept", "a new concept"
		}
	}
	// What comparisons taught steers ideas only while Dream's taste is on.
	if b.steering.On && b.kind == "image" && !onCloud {
		prefer(params, in.Model, b.learnt.scores, b.catalogue[in.Model], b.rng.Float64(), b.mix)
	}
	if size := b.aspect(in.Model); size != "" && !onCloud {
		params["size"] = size
	}
	if len(params) > 0 {
		in.Params = params
	}
	if onCloud {
		c.Provider = store.ProviderCloud
	}
	if person != "" {
		c.Prompt = trimPrompt(c.Prompt + "\n" + person)
	}
	*b.draft = writing{template: c.Prompt, reason: reason, kind: b.kind, model: in.Model, loras: names(stackOf(params["loras"])),
		concept: concept, aim: aim, liked: b.liked(c.Source == "explore"), person: person}
	return withInputs(c, in), nil
}

// cloudShare is how often a Radiance kind's new idea runs on a cloud model while the Cloud limit
// has room to spare.
const cloudShare = .1

// characterShare is how often a new idea features one of the account's Library characters, on a
// model whose card takes their reference pictures; characterOffset keeps its turns off the cloud's.
const (
	characterShare  = .1
	characterOffset = 5
)

// character features one of the account's Library characters with reference pictures in a new
// idea: it draws a model whose card takes reference pictures (an editing image model, or a video
// model's reference images) and sets the references it takes. It returns the line that names them,
// or "" without a character or a model to carry one.
func (b builder) character(in *inputs) (string, error) {
	if !b.account.Access.Features["characters"] {
		return "", nil
	}
	limits := map[string]int{}
	for _, model := range b.models {
		card := b.cards[model]
		switch {
		case b.kind == "image" && card.Edit:
			limits[model] = min(4, card.References)
		case b.kind == "video":
			limits[model] = card.VideoReferences
		}
		if limits[model] <= 0 {
			delete(limits, model)
		}
	}
	if len(limits) == 0 {
		return "", nil
	}
	rows, err := b.tx.QueryContext(b.ctx, `SELECT name,description,data FROM library_items WHERE owner_id=? AND kind='people' ORDER BY id`, b.account.ID)
	if err != nil {
		if strings.Contains(err.Error(), "no such table") {
			return "", nil
		}
		return "", err
	}
	type person struct {
		name, description string
		refs              []int64
	}
	var people []person
	for rows.Next() {
		var p person
		var data []byte
		if err := rows.Scan(&p.name, &p.description, &data); err != nil {
			rows.Close()
			return "", err
		}
		var refs struct{ ReferenceIDs []int64 }
		_ = json.Unmarshal(data, &refs)
		if p.refs = refs.ReferenceIDs; len(p.refs) > 0 {
			people = append(people, p)
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(people) == 0 {
		return "", err
	}
	p := people[b.rng.IntN(len(people))]
	in.Model = b.mix.model(slices.Sorted(maps.Keys(limits)), b.learnt.scores, b.rng)
	in.Person, in.References, in.Roles = p.name, p.refs[:min(limits[in.Model], len(p.refs))], nil
	if b.kind == "video" {
		for range in.References {
			in.Roles = append(in.Roles, "reference")
		}
	}
	return "Featuring " + p.name + ". " + sentence(p.description), nil
}

// aspect is a new image idea's size, drawn from the model's own shape, landscape, portrait and the
// shapes the person likes, leaving out those they never want, at about the model's own pixels; ""
// keeps the model's own.
func (b builder) aspect(model string) string {
	own := b.shapes[model]
	if b.kind != "image" || b.provider != store.ProviderRadiance || own.width <= 0 || own.height <= 0 {
		return ""
	}
	shapes := []float64{float64(own.width) / float64(own.height), 3. / 2, 2. / 3}
	for _, ref := range b.steering.Likes.Refs {
		if ratio, err := strconv.ParseFloat(ref.ID, 64); ref.Kind == "shapes" && err == nil && ratio >= .25 && ratio <= 4 {
			shapes = append(shapes, ratio)
		}
	}
	shapes = slices.DeleteFunc(shapes, func(ratio float64) bool {
		return b.steering.Lean("shapes", strconv.FormatFloat(math.Round(ratio*100)/100, 'f', -1, 64)) == 0
	})
	if len(shapes) == 0 {
		return ""
	}
	ratio := shapes[b.rng.IntN(len(shapes))]
	area := float64(own.width * own.height)
	width := math.Floor(math.Sqrt(area*ratio)/16) * 16
	height := math.Floor(area/width/16) * 16
	if width < 16 || height < 16 || int(width) == own.width && int(height) == own.height {
		return ""
	}
	return fmt.Sprintf("%dx%d", int(width), int(height))
}

func (b builder) projectIdea(p project) (card, error) {
	prompt := p.Brief.Description
	if p.Brief.Styles != "" {
		prompt += "\nStyle: " + p.Brief.Styles
	}
	if p.Brief.Avoid != "" {
		prompt += "\nAvoid: " + p.Brief.Avoid
	}
	models := b.models
	if len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
	}
	in := inputs{Project: p.Name, Styles: p.Brief.Styles}
	if len(models) > 0 {
		in.Model = b.mix.model(models, b.learnt.scores, b.rng)
	}
	draft := writing{kind: b.kind, model: in.Model, liked: b.liked(false), project: &p}
	if p.Person != "" && b.account.Access.Features["characters"] {
		var name, description string
		var data []byte
		err := b.tx.QueryRowContext(b.ctx, `SELECT name,description,data FROM library_items WHERE owner_id=? AND kind='people' AND id=?`,
			b.account.ID, p.Person).Scan(&name, &description, &data)
		if err == nil {
			var refs struct{ ReferenceIDs []int64 }
			_ = json.Unmarshal(data, &refs)
			limit := 4
			if b.kind == "video" {
				limit = 1
			}
			in.Person, in.References = name, refs.ReferenceIDs[:min(limit, len(refs.ReferenceIDs))]
			draft.person = "Featuring " + name + ". " + sentence(description)
			prompt += "\n" + draft.person
		} else if !errors.Is(err, sql.ErrNoRows) && !strings.Contains(err.Error(), "no such table") {
			return card{}, err
		}
	}
	c := card{Source: "project", ProjectID: &p.ID, Reason: "Following the project brief for " + p.Name, Prompt: trimPrompt(prompt)}
	draft.template = c.Prompt
	*b.draft = draft
	return withInputs(c, in), nil
}

// liked are the liked prompts a new idea's writer sees, taking turns through the account's best
// liked; fewer for exploring.
func (b builder) liked(explore bool) []string {
	n := min(len(b.prompts), 3)
	if explore {
		n = min(n, 1)
	}
	out := make([]string, n)
	for i := range out {
		out[i] = b.prompts[(b.count+i)%len(b.prompts)]
	}
	return out
}

// comparison is a kept or liked image made two or three ways with one seed, varying one thing;
// its project's limits bound every side.
func (b builder) comparison() (card, error) {
	if b.kind != "image" || b.available < 2 {
		return card{}, nil
	}
	bases, err := kept(b.ctx, b.tx, b.account.ID, "comparison", 20, false)
	if bases = b.usable(bases); err != nil {
		return card{}, err
	}
	for _, source := range bases {
		p, err := b.project(source.projectID)
		if err != nil {
			return card{}, err
		}
		axes := comparisonAxes(source, b.models, b.catalogue, p, b.learnt, b.rng)
		if len(axes) == 0 {
			continue
		}
		x, sides := drawAxis(axes, b.settings, b.available)
		c := card{Format: "pair", Members: len(sides), Source: "comparison", Question: x.question, Axis: x.name, Subject: x.subject, SourceID: &source.id,
			Reason: "Comparing a result you kept", Prompt: trimPrompt(source.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return withInputs(c, inputs{Sides: sides, SourceID: source.id, Likes: []string{source.prompt}}), nil
	}
	return card{}, nil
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

// seriesShare is the percent of image turns that start a series from a liked or kept image.
var seriesShare = map[string]float64{"off": 0, "occasional": .02, "moreOften": .08}

// outings are the series outings: a night out or a day out through its own places and times.
var outings = []struct {
	title         string
	places, times [][2]string
}{
	{"Night Out", [][2]string{{"Rooftop Bar", "a rooftop bar above the city"}, {"Back Street", "a neon-lit back street in the rain"},
		{"Diner", "an all-night diner"}, {"Hotel Room", "a hotel room high above the city"},
		{"Beach", "a quiet beach with the city lights across the water"}, {"Jazz Club", "a jazz club"},
		{"Night Market", "a night market"}, {"Subway", "an empty subway platform"}, {"Terrace", "a penthouse terrace"},
		{"Backstage", "a backstage dressing room"}},
		[][2]string{{"Dusk", "dusk, the last light fading"}, {"Evening", "early evening"}, {"Late Evening", "late evening"},
			{"Midnight", "midnight"}, {"Small Hours", "the small hours"}, {"Before Dawn", "just before dawn"}}},
	{"Day Out", [][2]string{{"Farmers Market", "a busy farmers market"}, {"Hiking Trail", "a hiking trail above a lake"},
		{"Park", "a sunny city park"}, {"Boardwalk", "a seaside boardwalk"}, {"Botanical Garden", "a botanical garden glasshouse"},
		{"Cafe Terrace", "a sidewalk cafe terrace"}, {"Sailboat", "a small sailboat on open water"},
		{"Flower Field", "a field of wildflowers"}, {"Old Town Square", "an old town square"}, {"Beach", "a bright beach at midday"}},
		[][2]string{{"Early Morning", "early morning, soft low sun"}, {"Morning", "mid-morning"}, {"Midday", "midday"},
			{"Afternoon", "early afternoon"}, {"Late Afternoon", "late afternoon"}, {"Golden Hour", "golden hour"}}},
}

// series follows a liked or kept image's character through four places and times of one outing,
// on its model with its LoRAs, size and references, each shot building on the ones before.
func (b builder) series() (card, error) {
	share := seriesShare[b.settings.ImageSeries]
	if b.kind != "image" || b.settings.MixExisting == 0 || b.available < seriesLength || !turn(b.kindCount, share) {
		return card{}, nil
	}
	bases, err := kept(b.ctx, b.tx, b.account.ID, "series", 20, true)
	if bases = b.usable(bases); err != nil || len(bases) == 0 {
		return card{}, err
	}
	source := bases[0]
	p, err := b.project(source.projectID)
	if err != nil {
		return card{}, err
	}
	outing := outings[rand.IntN(len(outings))]
	places := slices.Clone(outing.places)
	rand.Shuffle(len(places), func(i, j int) { places[i], places[j] = places[j], places[i] })
	first := rand.IntN(len(outing.times) - seriesLength + 1)
	in := inputs{Series: outing.title, SourceID: source.id, Model: source.model, Likes: []string{source.prompt},
		Params: carried(source.params), References: source.references}
	var earlier []string
	for i := range seriesLength {
		place, at := places[i], outing.times[first+i]
		shot := "The same character as in this scene, now at " + place[1] + ", " + at[1] + "."
		if len(earlier) > 0 {
			shot += " Earlier in the " + strings.ToLower(outing.title) + ": " + strings.Join(earlier, "; ") + "."
		}
		in.Prompts = append(in.Prompts, trimPrompt(source.prompt)+"\n"+shot)
		earlier = append(earlier, place[1]+" at "+at[1])
	}
	c := card{Format: "set", Members: seriesLength, Source: "series", SourceID: &source.id, Reason: "A " + strings.ToLower(outing.title) + " with a result you liked",
		Prompt: trimPrompt(source.prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	return withInputs(c, in), nil
}

// existing revisits a liked or kept image on its model with its LoRAs and size, changes one for
// changeShare of image turns, or animates one; Clip Continuations' share of clips extends a kept or
// liked clip instead.
func (b builder) existing() (card, error) {
	if b.kind == "video" {
		if turn(b.kindCount, float64(b.settings.ClipContinuations)/100) {
			if c, err := b.extend(0); err != nil || c.Prompt != "" {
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
	bases, err := kept(b.ctx, b.tx, b.account.ID, "revisit", 20, true)
	if bases = b.usable(bases); err != nil || len(bases) == 0 {
		return card{}, err
	}
	source := bases[0]
	p, err := b.project(source.projectID)
	if err != nil {
		return card{}, err
	}
	c := card{Source: "revisit", SourceID: &source.id, Reason: "Revisiting a result you kept", Prompt: trimPrompt(source.prompt)}
	if p != nil {
		c.ProjectID = &p.ID
	}
	return withInputs(c, inputs{SourceID: source.id, Model: source.model, Likes: []string{source.prompt},
		Params: carried(source.params), References: source.references}), nil
}

// changeShare is the share of Existing Work image turns that change a kept or liked image.
const changeShare = 1. / 3

// change applies a Library change template to a kept or liked image: an edit on a model whose card
// edits pictures, with the image as its reference, or else, where the template allows, a
// recreation on the image's own model with its seed and settings. The writer applies the change to
// the image's prompt; without one, the change is named after the prompt.
func (b builder) change() (card, error) {
	if b.kind != "image" || b.provider != store.ProviderRadiance {
		return card{}, nil
	}
	templates, err := library.Styles(b.ctx, b.s.Store, b.account, "change")
	if err != nil || len(templates) == 0 {
		return card{}, err
	}
	bases, err := kept(b.ctx, b.tx, b.account.ID, "change", 20, false)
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
			in := inputs{SourceID: source.id, Likes: []string{source.prompt}, Change: template.Name}
			reason := "Editing an image you kept: "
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
				reason = "Recreating an image you kept: "
			default:
				continue
			}
			c := card{Source: "change", SourceID: &source.id, Reason: reason + template.Name,
				Prompt: trimPrompt(source.prompt) + "\nChange: " + sentence(template.Description)}
			if p != nil {
				c.ProjectID = &p.ID
			}
			*b.draft = writing{kind: b.kind, model: in.Model, change: template.Instruction, source: source.prompt, mode: in.Mode}
			return withInputs(c, in), nil
		}
	}
	return card{}, nil
}

// bridgeMotion directs a clip between a kept image and a kept edit of it.
const bridgeMotion = "The clip moves naturally from the opening frame to the closing frame in one continuous shot, with the sounds of the place."

// bridge animates from a kept or liked image to a kept or liked edit of it, on a video model whose
// card starts and ends on a picture; each edit once.
func (b builder) bridge() (card, error) {
	var keyframes []string
	for _, model := range b.models {
		if b.cards[model].EndFrame {
			keyframes = append(keyframes, model)
		}
	}
	if len(keyframes) == 0 {
		return card{}, nil
	}
	var edit, source int64
	var prompt string
	var projectID *int64
	err := b.tx.QueryRowContext(b.ctx, `SELECT m.id,c.source_id,m.prompt,c.project_id FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id
		JOIN media m ON m.id=dm.media_id JOIN media x ON x.id=c.source_id
		WHERE c.account_id=?1 AND m.account_id=?1 AND c.source='change' AND c.inputs->>'mode'='edit' AND dm.choice IN ('keep','like')
		AND m.deleted_at IS NULL AND m.hidden=0 AND x.deleted_at IS NULL AND m.prompt!=''
		AND NOT EXISTS(SELECT 1 FROM dream_cards a WHERE a.account_id=?1 AND a.source='animate' AND a.source_id=m.id)
		ORDER BY m.id DESC LIMIT 1`, b.account.ID).Scan(&edit, &source, &prompt, &projectID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && excluded(prompt, b.steering.Phrases()) {
		return card{}, nil
	}
	if err != nil {
		return card{}, err
	}
	p, err := b.project(projectID)
	if err != nil {
		return card{}, err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		keyframes = slices.DeleteFunc(keyframes, func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		if len(keyframes) == 0 {
			return card{}, nil
		}
	}
	c := card{Source: "animate", SourceID: &edit, Reason: "Animating from an image you kept to your kept edit of it",
		Prompt: trimPrompt(prompt) + "\n" + bridgeMotion}
	if p != nil {
		c.ProjectID = &p.ID
	}
	return withInputs(c, inputs{SourceID: edit, Model: b.mix.model(keyframes, b.learnt.scores, b.rng),
		References: []int64{source, edit}, Roles: []string{"start", "end"}}), nil
}

// remasterShare is the share of video turns that remaster a kept or liked clip while one qualifies.
const remasterShare = .1

// remaster remakes a kept or liked clip from its own start frame on a model of a stronger tier, or
// one framing it at least remasterScale times larger; never a downgrade.
func (b builder) remaster() (card, error) {
	if b.kind != "video" || b.settings.VideoRemasters != "whenEligible" || !turn(b.kindCount, remasterShare) {
		return card{}, nil
	}
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.width,m.height,
		(SELECT json_group_array(r.media_id ORDER BY r.position) FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL),
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m
		WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND EXISTS(SELECT 1 FROM job_references r WHERE r.job_id=m.job_id AND r.media_id IS NOT NULL)
		AND (m.verdict='star' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice IN ('keep','like')))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND (c.source_id=m.id AND c.source='remaster'
			OR c.source='remaster' AND EXISTS(SELECT 1 FROM dream_jobs d WHERE d.card_id=c.id AND d.job_id=m.job_id)))
		ORDER BY m.verdict='star' DESC,m.id DESC LIMIT 20`, b.account.ID)
	if err != nil {
		return card{}, err
	}
	type clip struct {
		id            int64
		prompt, model string
		width, height int
		refs          []int64
		projectID     *int64
	}
	var clips []clip
	for rows.Next() {
		var c clip
		var refs []byte
		if err := rows.Scan(&c.id, &c.prompt, &c.model, &c.width, &c.height, &refs, &c.projectID); err != nil {
			rows.Close()
			return card{}, err
		}
		_ = json.Unmarshal(refs, &c.refs)
		clips = append(clips, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return card{}, err
	}
	for _, clip := range clips {
		if excluded(clip.prompt, b.steering.Phrases()) {
			continue
		}
		p, err := b.project(clip.projectID)
		if err != nil {
			return card{}, err
		}
		source, known := b.shapes[clip.model]
		var target string
		for _, model := range b.models {
			if model == clip.model || (p != nil && len(p.Constraints.Models) > 0 && !slices.Contains(p.Constraints.Models, model)) {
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
		c := card{Source: "remaster", SourceID: &clip.id, Reason: "Remastering a clip you kept on " + target, Prompt: trimPrompt(clip.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return withInputs(c, inputs{SourceID: clip.id, Model: target, References: clip.refs}), nil
	}
	return card{}, nil
}

// continueMotion directs a clip that starts from the last frame of the clip it continues.
const continueMotion = "Continue one beat from the first frame. Keep recognizable faces, body proportions, clothing, subject scale and framing. Continue the existing camera movement."

// continuation continues a clip kept or liked in Dream this past week until its chain of extends
// reaches Target Length.
func (b builder) continuation() (card, error) {
	if b.kind != "video" || b.settings.TargetLength == 0 {
		return card{}, nil
	}
	return b.extend(b.settings.TargetLength)
}

// extend continues a kept or liked clip from its last frame on its own model with its LoRAs and
// size, once per clip and never one already extended. With a target it takes only clips kept or
// liked in Dream this past week whose chain of extends is shorter than target seconds.
func (b builder) extend(target int) (card, error) {
	var since int64
	if target > 0 {
		since = time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	}
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.settings,
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND m.origin NOT IN ('upload','share','import','civitai','reddit') AND m.action!='video-edit'
		AND (m.verdict='star' AND ?2=0 OR EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			WHERE dm.media_id=m.id AND dm.choice IN ('keep','like') AND coalesce(c.decided_at,0)>=?2))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='extend')
		AND NOT EXISTS(SELECT 1 FROM media e WHERE e.parent_id=m.id AND e.action='extend' AND e.deleted_at IS NULL)
		ORDER BY m.verdict='star' DESC,m.id DESC LIMIT 20`, b.account.ID, since)
	if err != nil {
		return card{}, err
	}
	var clips []base
	for rows.Next() {
		var clip base
		var settings []byte
		if err := rows.Scan(&clip.id, &clip.prompt, &clip.model, &settings, &clip.projectID); err != nil {
			rows.Close()
			return card{}, err
		}
		clip.params = requestOf(settings, "video")
		clips = append(clips, clip)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return card{}, err
	}
	for _, clip := range clips {
		if excluded(clip.prompt, b.steering.Phrases()) || !slices.Contains(b.models, clip.model) {
			continue
		}
		if target > 0 {
			// The clip's length with the clips it extends, back to the one that started it.
			var seconds float64
			if err := b.tx.QueryRowContext(b.ctx, `WITH RECURSIVE chain(parent,action,duration) AS (
				SELECT parent_id,action,duration FROM media WHERE id=?
				UNION ALL SELECT m.parent_id,m.action,m.duration FROM media m JOIN chain c ON m.id=c.parent WHERE c.action='extend')
				SELECT sum(duration) FROM chain`, clip.id).Scan(&seconds); err != nil {
				return card{}, err
			}
			if seconds >= float64(target) {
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
		reason := "Extending a clip you kept"
		if target > 0 {
			reason = fmt.Sprintf("Continuing a clip you kept to %d seconds", target)
		}
		c := card{Source: "extend", SourceID: &clip.id, Reason: reason, Prompt: trimPrompt(strings.TrimSuffix(clip.prompt, "\n"+continueMotion)) + "\n" + continueMotion}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return withInputs(c, inputs{SourceID: clip.id, Model: clip.model, Params: carried(clip.params)}), nil
	}
	return card{}, nil
}

// animate turns a liked or kept image into a clip, with its project's animation theme, on a
// video model its project allows; an image whose project allows none is left.
func (b builder) animate() (card, error) {
	bases, err := kept(b.ctx, b.tx, b.account.ID, "animate", 20, true)
	if bases = b.usable(bases); err != nil {
		return card{}, err
	}
	for _, source := range bases {
		p, err := b.project(source.projectID)
		if err != nil {
			return card{}, err
		}
		motion := b.motion()
		if p != nil {
			if len(p.Constraints.Models) > 0 && !slices.ContainsFunc(b.models, func(m string) bool { return slices.Contains(p.Constraints.Models, m) }) {
				continue
			}
			if p.AnimationTheme != "" {
				if motion, err = b.themeMotion(p.AnimationTheme); err != nil {
					return card{}, err
				}
			}
		}
		c := card{Source: "animate", SourceID: &source.id, Reason: "Animating an image you liked",
			Prompt: trimPrompt(source.prompt) + "\n" + motion}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return withInputs(c, inputs{SourceID: source.id, References: []int64{source.id}}), nil
	}
	return card{}, nil
}

// shape is what a model's defaults say of it: its speed tier and frame.
type shape struct {
	rank          int
	width, height int
	// fixedSteps is true when the card gives one step count, which the model runs and refuses to change.
	fixedSteps bool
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

// shapes reads each model's tier and frame from its defaults.
// cardActions are what a card's results do to its source.
var cardActions = map[string]string{"animate": "animate", "extend": "extend", "remaster": "recreate"}

// cards are the Radiance models' capabilities, none for a cloud provider.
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
		width, height := radiance.Size(size)
		out[model] = shape{rank: slices.Index(queue.Tiers, cards[model].Tier(int(steps))), width: width, height: height, fixedSteps: cards[model].FixedSteps > 0}
	}
	return out
}
