package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var (
	errNothing = errors.New("no Dream card fits today's allowance")
	errLimits  = errors.New("no configured Dream model meets the project's limits")
	errSource  = errors.New("Dream couldn't read the last frame of the clip to continue")
)

// inputs is what a card was made from, kept as its Why and read again when its jobs are built.
type inputs struct {
	Idea       string   `json:"idea,omitempty"`
	Project    string   `json:"project,omitempty"`
	Likes      []string `json:"likes,omitempty"`
	Styles     string   `json:"styles,omitempty"`
	Person     string   `json:"person,omitempty"`
	Axis       string   `json:"axis,omitempty"`
	Subject    string   `json:"subject,omitempty"`
	Sides      []side   `json:"sides,omitempty"`
	Prompts    []string `json:"prompts,omitempty"`
	Model      string   `json:"model,omitempty"`
	References []int64  `json:"referenceIds,omitempty"`
	Steered    int64    `json:"steeredBy,omitempty"`
	SourceID   int64    `json:"sourceMedia,omitempty"`
	// Params are request settings every member keeps, such as a source's LoRAs and size.
	Params map[string]any `json:"params,omitempty"`
	Series string         `json:"series,omitempty"`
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
	"an off-centre subject and generous negative space",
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
	case "revisit", "series", "remaster", "animate", "extend":
		return "existing"
	case "love":
		return ""
	}
	return "new"
}

// deckOrder lists the mix categories furthest below their share of the recent deck first, as
// legacy's deckOrder did.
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

func (s *service) propose(ctx context.Context, a store.Account, state accountState, kind string, provider store.Backend, models []string,
	available int, catalogue map[string][]string, shapes map[string]shape, full func(source string) bool) (card, error) {
	prompts, err := taste.Inspiration(ctx, s.Store, a.ID, "dream")
	if err != nil {
		return card{}, err
	}
	steering, err := taste.SteeringFor(ctx, s.Store, a.ID, "dream")
	if err != nil {
		return card{}, err
	}
	families, err := s.families(ctx)
	if err != nil {
		return card{}, err
	}
	var c card
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		current, err := s.readState(ctx, tx, a)
		if err != nil {
			return err
		}
		if current.Paused || current.Version != state.Version {
			return errConflict
		}
		b := builder{s: s, tx: tx, ctx: ctx, account: a, settings: current.Effective, kind: kind, provider: provider,
			models: models, available: available, prompts: prompts, catalogue: catalogue, shapes: shapes, steering: steering,
			learnt: learnt{families: families}}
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
		// More Like This, series, continuations and remasters take their turns before the mix, as
		// legacy's did, while the feed has room. A mix category with no room is skipped.
		for _, first := range []func() (card, error){b.steered, b.series, b.continuation, b.remaster} {
			if full("") {
				break
			}
			if c, err = first(); err != nil {
				return err
			}
			if c.Prompt != "" {
				return b.insert(&c)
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
				return b.insert(&c)
			}
		}
		return errNothing
	})
	return c, err
}

// builder writes one new card for an account inside the proposing transaction.
type builder struct {
	s         *service
	tx        *sql.Tx
	ctx       context.Context
	account   store.Account
	settings  personal
	kind      string
	provider  store.Backend
	models    []string
	available int
	prompts   []string
	catalogue map[string][]string
	shapes    map[string]shape
	learnt    learnt
	steering  taste.Steering
	count     int
	kindCount int
}

// excluded reports whether a prompt names one of the account's Taste exclusions.
func excluded(prompt string, exclusions []string) bool {
	lower := strings.ToLower(prompt)
	return slices.ContainsFunc(exclusions, func(e string) bool { return strings.Contains(lower, strings.ToLower(e)) })
}

// usable keeps the sources new work may build on: none naming a Taste exclusion and, while
// Dream's taste is off, only results kept in Dream rather than liked in the gallery.
func (b builder) usable(bases []base) []base {
	return slices.DeleteFunc(bases, func(x base) bool {
		return excluded(x.prompt, b.steering.Exclusions) || (!b.steering.On && !x.dreamKept)
	})
}

func (b builder) insert(c *card) error {
	if c.Prompt == "" {
		return nil
	}
	c.Kind, c.Provider, c.CreatedAt = b.kind, b.provider, time.Now().UnixMilli()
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
	return b.tx.QueryRowContext(b.ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,kind,status,prompt,reason,source_id,created_at,project_id,provider,inputs)
		VALUES (?,?,?,?,?,?,'pending',?,?,?,?,?,?,?) RETURNING id`, b.account.ID, c.Format, c.Members, c.Source, c.Question, c.Kind,
		c.Prompt, c.Reason, c.SourceID, c.CreatedAt, c.ProjectID, c.Provider, string(c.Inputs)).Scan(&c.ID)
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
	if excluded(prompt, b.steering.Exclusions) {
		_, err := b.tx.ExecContext(b.ctx, `DELETE FROM dream_steers WHERE account_id=?`, b.account.ID)
		return card{}, err
	}
	if _, err := b.tx.ExecContext(b.ctx, `UPDATE dream_steers SET remaining=remaining-1 WHERE account_id=?`, b.account.ID); err != nil {
		return card{}, err
	}
	c := card{Source: "steer", SourceID: &mediaID, Reason: "More like a result you kept",
		Prompt: trimPrompt(prompt) + "\nExplore a fresh take on this idea with " + framing[b.count%len(framing)] + "."}
	return withInputs(c, inputs{Idea: "steer", Steered: cardID, SourceID: mediaID, Model: model, Likes: []string{prompt}}), nil
}

// idea is a new idea: a project's brief, a prompt learnt from the account's likes, or exploration.
func (b builder) idea() (card, error) {
	share, err := exploreShare(b.ctx, b.tx, b.account.ID, b.settings.Exploration)
	if err != nil {
		return card{}, err
	}
	if !turn(b.count, share) && b.count%2 == 0 {
		p, err := enabledProject(b.ctx, b.tx, b.account.ID)
		if err != nil {
			return card{}, err
		}
		if p.ID != 0 {
			return b.projectIdea(p)
		}
	}
	if len(b.prompts) > 0 && !turn(b.count, share) {
		like := b.prompts[b.count%len(b.prompts)]
		c := card{Source: "taste", Reason: "Learnt from your ratings",
			Prompt: trimPrompt(like) + "\nTry " + framing[b.count%len(framing)] + "."}
		return withInputs(c, inputs{Idea: "taste", Likes: []string{like}}), err
	}
	var legacyCount int
	if err := b.tx.QueryRowContext(b.ctx, `SELECT min(count(*),100) FROM dream_legacy_history h,
		json_each(h.value,'$.recent') WHERE h.account_id=? AND h.kind='dream'`, b.account.ID).Scan(&legacyCount); err != nil {
		return card{}, err
	}
	index := b.count + legacyCount
	subject := subjects[index%len(subjects)]
	frame := framing[(index/len(subjects))%len(framing)]
	light := lighting[(index/(len(subjects)*len(framing)))%len(lighting)]
	c := card{Source: "explore", Reason: "Exploring " + subject,
		Prompt: "Create a scene of " + subject + " with " + frame + " and " + light + "."}
	return withInputs(c, inputs{Idea: "explore"}), nil
}

func (b builder) projectIdea(p project) (card, error) {
	prompt := p.Brief.Description
	if p.Brief.Styles != "" {
		prompt += "\nStyle: " + p.Brief.Styles
	}
	if p.Brief.Avoid != "" {
		prompt += "\nAvoid: " + p.Brief.Avoid
	}
	in := inputs{Idea: "project", Project: p.Name, Styles: p.Brief.Styles}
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
			prompt += "\nFeaturing " + name + ". " + sentence(description)
		} else if !errors.Is(err, sql.ErrNoRows) && !strings.Contains(err.Error(), "no such table") {
			return card{}, err
		}
	}
	c := card{Source: "project", ProjectID: &p.ID, Reason: "Following the project brief for " + p.Name, Prompt: trimPrompt(prompt)}
	return withInputs(c, in), nil
}

// comparison is a kept or liked image made two or three ways with one seed, varying one thing,
// as legacy's comparisons were; its project's limits bound every side.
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
		axes := comparisonAxes(source, b.models, b.catalogue, p, b.learnt)
		if len(axes) == 0 {
			continue
		}
		x, sides := drawAxis(axes, b.settings, b.available)
		c := card{Format: "pair", Members: len(sides), Source: "comparison", Question: x.question, SourceID: &source.id,
			Reason: "Comparing a result you kept", Prompt: trimPrompt(source.prompt)}
		if p != nil {
			c.ProjectID = &p.ID
		}
		return withInputs(c, inputs{Idea: "comparison", Axis: x.name, Subject: x.subject, Sides: sides, SourceID: source.id, Likes: []string{source.prompt}}), nil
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

// seriesShare is the percent of image turns that start a series from a liked or kept image, as legacy's.
var seriesShare = map[string]float64{"off": 0, "occasional": .02, "moreOften": .08}

// stop is a place and time on a series' outing.
type stop struct{ title, place, time string }

// outings are legacy's series outings: a night out or a day out through its own places and times.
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
	in := inputs{Idea: "series", Series: outing.title, SourceID: source.id, Model: source.model, Likes: []string{source.prompt},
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

// existing revisits a liked or kept image on its model with its LoRAs and size, or animates one;
// Clip Continuations' share of clips extends a kept or liked clip instead.
func (b builder) existing() (card, error) {
	if b.kind == "video" {
		if turn(b.kindCount, float64(b.settings.ClipContinuations)/100) {
			if c, err := b.extend(0); err != nil || c.Prompt != "" {
				return c, err
			}
		}
		return b.animate()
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
	return withInputs(c, inputs{Idea: "revisit", SourceID: source.id, Model: source.model, Likes: []string{source.prompt},
		Params: carried(source.params), References: source.references}), nil
}

// remasterShare is the share of video turns that remaster a kept or liked clip while one qualifies.
const remasterShare = .1

// remaster remakes a kept or liked clip from its own start frame on a model of a stronger tier, or
// one framing it at least remasterScale times larger, as legacy's remasters did; never a downgrade.
func (b builder) remaster() (card, error) {
	if b.kind != "video" || b.settings.VideoRemasters != "whenEligible" || !turn(b.kindCount, remasterShare) {
		return card{}, nil
	}
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.width,m.height,j.request->'$.referenceIds',
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m JOIN jobs j ON j.account_id=m.account_id AND EXISTS(SELECT 1 FROM json_each(j.result_ids) r WHERE r.value=m.id)
		WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND json_array_length(j.request,'$.referenceIds')>0
		AND (m.verdict='like' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice IN ('keep','like')))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND (c.source_id=m.id AND c.source='remaster'
			OR c.source='remaster' AND EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs k ON k.id=d.job_id, json_each(k.result_ids) r WHERE d.card_id=c.id AND r.value=m.id)))
		ORDER BY m.verdict='like' DESC,m.id DESC LIMIT 20`, b.account.ID)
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
		if excluded(clip.prompt, b.steering.Exclusions) {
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
		return withInputs(c, inputs{Idea: "remaster", SourceID: clip.id, Model: target, References: clip.refs}), nil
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
	rows, err := b.tx.QueryContext(b.ctx, `SELECT m.id,m.prompt,m.model,m.params,
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id AND c.project_id IS NOT NULL)
		FROM media m WHERE m.account_id=?1 AND m.kind='video' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND m.origin NOT IN ('upload','share','import','civitai','reddit') AND m.action!='video-edit'
		AND (m.verdict='like' AND ?2=0 OR EXISTS(SELECT 1 FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			WHERE dm.media_id=m.id AND dm.choice IN ('keep','like') AND coalesce(c.decided_at,0)>=?2))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='extend')
		AND NOT EXISTS(SELECT 1 FROM media e WHERE e.parent_id=m.id AND e.action='extend' AND e.deleted_at IS NULL)
		ORDER BY m.verdict='like' DESC,m.id DESC LIMIT 20`, b.account.ID, since)
	if err != nil {
		return card{}, err
	}
	var clips []base
	for rows.Next() {
		var clip base
		var params []byte
		if err := rows.Scan(&clip.id, &clip.prompt, &clip.model, &params, &clip.projectID); err != nil {
			rows.Close()
			return card{}, err
		}
		_ = json.Unmarshal(params, &clip.params)
		clips = append(clips, clip)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return card{}, err
	}
	for _, clip := range clips {
		if excluded(clip.prompt, b.steering.Exclusions) || !slices.Contains(b.models, clip.model) {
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
		return withInputs(c, inputs{Idea: "extend", SourceID: clip.id, Model: clip.model, Params: carried(clip.params)}), nil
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
		return withInputs(c, inputs{Idea: "animate", SourceID: source.id, References: []int64{source.id}}), nil
	}
	return card{}, nil
}

// shape is what a model's defaults say of it: its speed tier and frame.
type shape struct {
	rank          int
	width, height int
}

// remasterScale is the least a remaster's frame grows its source's pixels on a model of the same tier.
const remasterScale = 1.25

// tierRank ranks a model by its default steps as legacy's tiers did: up to 4 steps is Turbo, up to
// 16 Fast, more Quality; without steps it is Standard.
func tierRank(steps float64) int {
	switch {
	case steps <= 0:
		return 2
	case steps <= 4:
		return 0
	case steps <= 16:
		return 1
	}
	return 3
}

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

func (s *service) shapes(ctx context.Context, a store.Account, kind string, models []string) map[string]shape {
	out := map[string]shape{}
	for _, model := range models {
		prepared, err := s.Queue.Prepare(ctx, a, store.Job{Kind: kind, Model: model, Request: json.RawMessage(`{"prompt":"x"}`)})
		if err != nil {
			continue
		}
		var params map[string]any
		_ = json.Unmarshal(prepared.Request, &params)
		steps, _ := number(params["num_inference_steps"])
		size, _ := params["size"].(string)
		width, height := radiance.Size(size)
		out[model] = shape{rank: tierRank(steps), width: width, height: height}
	}
	return out
}

func labels(c card) []string {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	out := make([]string, c.Members)
	for i := range out {
		if i < len(in.Sides) {
			out[i] = in.Sides[i].Label
		}
	}
	return out
}

// makeJobs builds a card's jobs, keeping a project card within its project's limits, and the
// inputs it adds to the card's Why.
func (s *service) makeJobs(ctx context.Context, a store.Account, c card, models []string, seconds int, catalogue map[string][]string) ([]store.Job, string, error) {
	var in inputs
	if len(c.Inputs) > 0 {
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			return nil, "", err
		}
	}
	var p *project
	var scores map[string]float64
	var loras library.LoRAs
	families, err := s.families(ctx)
	if err != nil {
		return nil, "", err
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if loras, err = s.readLoRAs(ctx, tx); err != nil {
			return err
		}
		if scores, err = axisScores(ctx, tx, a.ID); err != nil || c.ProjectID == nil {
			return err
		}
		found, err := getProject(ctx, tx, a.ID, *c.ProjectID)
		// An archived project no longer constrains its cards.
		if err == nil && !found.Archived {
			p = &found
		}
		if errors.Is(err, sql.ErrNoRows) {
			err = nil
		}
		return err
	})
	if err != nil {
		return nil, "", err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		if len(models) == 0 {
			return nil, "", errLimits
		}
	}
	// A remaster's model is its point; a side's model is what its comparison asks about; an extend
	// continues its clip on the clip's own model.
	fixed := in.Idea == "remaster" || in.Idea == "comparison" || in.Idea == "extend"
	if in.Model != "" && fixed && !slices.Contains(models, in.Model) {
		return nil, "", errLimits
	}
	if in.Idea == "extend" {
		// The clip is extended from its real last frame, kept in the gallery as its reference.
		clip, err := s.Store.Media(ctx, a.ID, in.SourceID)
		if err != nil || clip.DeletedAt != nil {
			return nil, "", errSource
		}
		frame, err := s.Media.SaveFrame(ctx, clip, -0.1)
		if err != nil {
			return nil, "", errSource
		}
		in.References = []int64{frame.ID}
	}
	jobs := make([]store.Job, 0, c.Members)
	seed := rand.Uint32()
	kind := jobKind(c.Kind, c.Provider)
	steering, err := taste.SteeringFor(ctx, s.Store, a.ID, "dream")
	if err != nil {
		return nil, "", err
	}
	// What comparisons taught steers ideas only while Dream's taste is on.
	learnt := steering.On && (in.Idea == "taste" || in.Idea == "explore")
	model := pickModel(models, scores)
	used := []string{}
	for i := range c.Members {
		params := map[string]any{}
		for key, value := range in.Params {
			params[key] = value
		}
		memberModel := model
		if c.Members > 1 && len(in.Sides) == 0 && in.Model == "" {
			memberModel = models[(slices.Index(models, model)+i)%len(models)]
		}
		if in.Model != "" && slices.Contains(models, in.Model) {
			memberModel = in.Model
		}
		memberSeed := uint64(seed) + uint64(i)
		prompt := c.Prompt
		if i < len(in.Sides) {
			memberSeed = uint64(seed)
			if in.Sides[i].Model != "" {
				if !slices.Contains(models, in.Sides[i].Model) {
					return nil, "", errLimits
				}
				memberModel = in.Sides[i].Model
			}
			for key, value := range in.Sides[i].Params {
				params[key] = value
			}
		}
		if i < len(in.Prompts) {
			prompt = in.Prompts[i]
		}
		if learnt && c.Kind == "image" {
			prefer(params, memberModel, scores, catalogue[memberModel], rand.Float64())
		}
		fitLoRAs(params, loras, prompt, families[memberModel])
		params["prompt"], params["seed"] = prompt, memberSeed
		if c.Kind == "video" && seconds > 0 {
			params["seconds"] = strconv.Itoa(seconds)
		}
		if len(in.References) > 0 {
			params["referenceIds"] = in.References
		}
		request, err := json.Marshal(params)
		if err != nil {
			return nil, "", fmt.Errorf("encode Dream input: %w", err)
		}
		job := store.Job{Kind: kind, Model: memberModel, Request: request, ParentID: c.SourceID, StagedSet: stagedSet(c.ID), Origin: "dream",
			Action: cardActions[c.Source]}
		if c.ProjectID != nil {
			job.OriginRef = strconv.FormatInt(*c.ProjectID, 10)
		}
		if p != nil {
			if job, err = s.constrain(ctx, a, job, *p, i); err != nil {
				return nil, "", err
			}
		}
		jobs = append(jobs, job)
		if !slices.Contains(used, memberModel) {
			used = append(used, memberModel)
		}
	}
	why, _ := json.Marshal(map[string]any{"models": used, "seed": seed})
	return jobs, string(why), nil
}

// constrain keeps a project card's request within the project's limits.
func (s *service) constrain(ctx context.Context, a store.Account, job store.Job, p project, index int) (store.Job, error) {
	prepared, err := s.Queue.Prepare(ctx, a, job)
	if err != nil {
		return job, err
	}
	var params map[string]any
	if err := json.Unmarshal(prepared.Request, &params); err != nil {
		return job, err
	}
	kind := strings.TrimPrefix(job.Kind, "cloud.")
	applyLimits(params, p, kind, a.Access.Features["loras"], index)
	job.Request, err = json.Marshal(params)
	return job, err
}

// applyLimits sets a request's LoRAs (adding a favourite when none is set), ranges, size and
// transparency from a project's limits, whether or not the model's defaults name them.
func applyLimits(params map[string]any, p project, kind string, loraAccess bool, index int) {
	c := p.Constraints
	loras, _ := params["loras"].([]any)
	if c.NoLoRAs {
		loras = nil
	} else if len(c.LoRAs) > 0 {
		loras = slices.DeleteFunc(loras, func(l any) bool {
			entry, _ := l.(map[string]any)
			name, _ := entry["name"].(string)
			return !slices.Contains(c.LoRAs, name)
		})
	}
	if len(loras) == 0 && !c.NoLoRAs && loraAccess {
		for _, favourite := range p.Brief.LoRAs {
			if len(c.LoRAs) == 0 || slices.Contains(c.LoRAs, favourite) {
				loras = []any{map[string]any{"name": favourite, "weight": 1}}
				break
			}
		}
	}
	if len(loras) > 0 {
		params["loras"] = loras
	} else {
		delete(params, "loras")
		delete(params, "lora")
	}
	for name, r := range c.Ranges {
		key := rangeParams[name]
		if key == "n" || (key == "seconds") != (kind == "video") {
			continue
		}
		value, known := number(params[key])
		switch {
		case !known && r.Min != nil && r.Max != nil:
			value = (*r.Min + *r.Max) / 2
		case !known && r.Min != nil:
			value = *r.Min
		case !known:
			value = *r.Max
		}
		if r.Min != nil {
			value = max(value, *r.Min)
		}
		if r.Max != nil {
			value = min(value, *r.Max)
		}
		if key == "guidance_scale" {
			params[key] = math.Round(value*10) / 10
		} else if key == "seconds" {
			params[key] = strconv.Itoa(int(math.Round(value)))
		} else {
			params[key] = math.Round(value)
		}
	}
	if len(c.Resolutions) > 0 {
		params["size"] = c.Resolutions[index%len(c.Resolutions)]
	} else if len(c.Aspects) > 0 {
		size, _ := params["size"].(string)
		width, height := radiance.Size(size)
		if width == 0 || height == 0 {
			width, height = 1024, 1024
		}
		params["size"] = aspectSize(width*height, c.Aspects[index%len(c.Aspects)])
	}
	if c.Transparent != nil && kind == "image" {
		params["background"] = map[bool]string{true: "transparent", false: "opaque"}[*c.Transparent]
	}
}

// number reads a request number, which seconds carry as text.
func number(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case string:
		n, err := strconv.ParseFloat(v, 64)
		return n, err == nil
	}
	return 0, false
}

// countWithin keeps a variations count within a project's count range.
func countWithin(count int, c constraints) int {
	r, ok := c.Ranges["count"]
	if !ok {
		return count
	}
	if r.Min != nil {
		count = max(count, int(math.Ceil(*r.Min)))
	}
	if r.Max != nil {
		count = min(count, int(*r.Max))
	}
	return max(1, min(8, count))
}

// aspectSize is a size of about this many pixels in an orientation, in multiples of 16.
func aspectSize(area int, aspect string) string {
	ratio := map[string]float64{"landscape": 3.0 / 2, "portrait": 2.0 / 3, "square": 1}[aspect]
	width := math.Round(math.Sqrt(float64(area)*ratio)/16) * 16
	height := math.Round(float64(area)/width/16) * 16
	return fmt.Sprintf("%dx%d", int(width), int(height))
}
