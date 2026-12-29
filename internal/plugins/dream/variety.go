package dream

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// weighted are values as options of equal share, but for the first few, which take the shares given.
func weighted(values []string, shares ...float64) []prompts.Option[string] {
	out := prompts.Even(values)
	for i, share := range shares {
		out[i].Share = share
	}
	return out
}

// baseMedia are realistic and classic artistic media for accounts without likes yet,
// leaving out novelty craft formats (miniatures, pixel art, dioramas, collages, printmaking).
var baseMedia = weighted(prompts.Media.Values[:8], 3, 2)

// lists are what a new image idea draws its look from, by the part they fill.
var lists = map[string][]prompts.Option[string]{
	"framing":    prompts.Even(prompts.Compositions.Values),
	"expression": prompts.Even(prompts.Expressions.Values),
	"gaze":       prompts.Even(prompts.Gazes.Values),
	"lighting":   prompts.Even(prompts.Lighting.Values),
	"mood":       prompts.Even(prompts.Moods.Values),
	"palette":    prompts.Even(prompts.Palettes.Values),
	"medium":     weighted(prompts.Media.Values, 2),
	"subject":    prompts.Even(prompts.Subjects.Values),
	"twist": prompts.Even([]string{
		"an impossible change of scale", "an object made of an unexpected material", "two different worlds meeting in one place",
		"an everyday moment from an unusual viewpoint", "nature behaving impossibly", "an animal or creature doing a human job",
		"a familiar place in another era",
	}),
}

// look is a new image idea's drawn medium, composition, action, expression, gaze, light, palette,
// setting, mood, subject and twist; each is "" where the idea keeps a basis's or brief's look
// or draws none.
type look struct {
	Medium  string `json:"medium,omitempty"`
	Framing string `json:"framing,omitempty"`
	Action  string `json:"action,omitempty"`
	// Expression and Gaze are how a person in the idea looks and where, played to fit the moment.
	Expression string `json:"expression,omitempty"`
	Gaze       string `json:"gaze,omitempty"`
	Lighting   string `json:"lighting,omitempty"`
	// OtherLighting is a second light the writer may take instead, which lit then settles.
	OtherLighting string `json:"-"`
	Palette       string `json:"palette,omitempty"`
	Setting       string `json:"setting,omitempty"`
	Mood          string `json:"mood,omitempty"`
	Subject       string `json:"subject,omitempty"`
	Twist         string `json:"twist,omitempty"`
}

// varietyHistory is how many of Dream's latest ideas a new one balances against, judgedIdeas how
// many judged ideas an option's like rate reads, and sceneHistory how many of its latest cards a new
// scene is drawn apart from.
const (
	varietyHistory  = 20
	judgedIdeas     = 200
	sceneHistory    = 200
	paletteShare    = .5
	expressionShare = .4
	moodShare       = .5
	twistShare      = .05
)

// faceLockingActions are actions that already determine the subject's eyes or expression, so
// drawing an independent expression or gaze would contradict them.
var faceLockingActions = []string{
	"asleep", "dozing", "eyes closed", "squinting", "yawning", "laughing",
	"singing", "whispering", "walking away", "lying flat", "blowing on", "biting into",
}

func actionFixesFace(action string) bool {
	lower := strings.ToLower(action)
	for _, cue := range faceLockingActions {
		if strings.Contains(lower, cue) {
			return true
		}
	}
	return false
}

// drawLook draws a new idea's look from the lists, in each the option furthest below its
// share of Dream's latest ideas and never the last idea's, leaving out any matching avoid, so
// ideas don't settle into one look: a composition, a scene (newScenes) and two lights to choose from
// always, which a project's brief overrules where it sets its own; expression and gaze optionally
// when the action does not already fix the face; and medium, mood, palette, subject and twist only
// where open, the medium from baseMedia until something is liked.
func drawLook(ctx context.Context, tx *sql.Tx, account int64, open, subject, exploratory, liked bool, avoid []string, rng *rand.Rand) (look, error) {
	var l look
	var err error
	drawFrom := func(id string, options []prompts.Option[string], into *string) {
		if err != nil {
			return
		}
		if len(avoid) > 0 {
			options = slices.DeleteFunc(slices.Clone(options), func(o prompts.Option[string]) bool {
				return excluded(o.Value, avoid)
			})
			if len(options) == 0 {
				return
			}
		}
		*into, err = drawOption(ctx, tx, account, id, options, rng)
	}
	draw := func(id string, into *string) {
		drawFrom(id, lists[id], into)
	}
	draw("framing", &l.Framing)
	draw("lighting", &l.Lighting)
	drawFrom("lighting", slices.DeleteFunc(slices.Clone(lists["lighting"]), func(o prompts.Option[string]) bool { return o.Value == l.Lighting }), &l.OtherLighting)
	if err != nil {
		return l, err
	}
	scenes, err := newScenes(ctx, tx, account, 1, avoid, rng)
	if err != nil {
		return l, err
	}
	l.Action, l.Setting = scenes[0].Activity, scenes[0].Place
	if !actionFixesFace(l.Action) && rng.Float64() < expressionShare {
		draw("expression", &l.Expression)
		draw("gaze", &l.Gaze)
	}
	if !open {
		return l, err
	}
	media := lists["medium"]
	if !liked {
		media = baseMedia
	}
	drawFrom("medium", media, &l.Medium)
	if rng.Float64() < moodShare {
		draw("mood", &l.Mood)
	}
	if subject {
		draw("subject", &l.Subject)
	}
	if rng.Float64() < paletteShare {
		draw("palette", &l.Palette)
	}
	if exploratory && rng.Float64() < twistShare {
		draw("twist", &l.Twist)
	}
	return l, err
}

// lit is the look with the light its written prompt used, so Dream learns from that one: the one
// more of whose words the prompt holds.
func (l look) lit(prompt string) look {
	held := func(light string) float64 {
		return 1 - float64(prompts.Added(light, prompt))/float64(max(1, prompts.Added(light, "")))
	}
	if l.OtherLighting != "" && held(l.OtherLighting) > held(l.Lighting) {
		l.Lighting = l.OtherLighting
	}
	return l
}

// newScenes draws n places and activities unlike each other, those of the account's latest work and
// those of Dream's latest cards, leaving out what avoid names. What they liked has no say in it.
func newScenes(ctx context.Context, tx *sql.Tx, account int64, n int, avoid []string, rng *rand.Rand) ([]prompts.Scene, error) {
	recent, err := store.RecentPrompts(ctx, tx, account)
	if err != nil {
		return nil, err
	}
	// Cards whose jobs aren't queued yet count too, by the scene each was given and by its prompts.
	for _, part := range []string{"prompt", "inputs->>'setting'", "inputs->>'action'", "inputs->>'prompts'"} {
		cards, err := column(ctx, tx, `SELECT `+part+` FROM dream_cards WHERE account_id=? AND status!='withdrawn'
			AND `+part+` IS NOT NULL ORDER BY id DESC LIMIT ?`, account, sceneHistory)
		if err != nil {
			return nil, err
		}
		recent = append(recent, cards...)
	}
	return prompts.Scenes(rng, n, recent, func(v string) bool { return excluded(v, avoid) }), nil
}

// closeShare is the share of reruns of a liked prompt that stay in its place.
const closeShare = .2

// rerun is the change that makes a liked prompt anew: most move to scene (moved), and a few stay
// where they are and catch another moment there, as all do where p's brief names their place.
func rerun(rng *rand.Rand, scene prompts.Scene, p *project) (change string, moved bool) {
	change = "Keep the subject, their look, the place, and the medium and style, and catch another moment there: a new action and pose, with this light and framing where they suit it. " +
		prompts.Cues(rng, 1, prompts.Lighting, prompts.Compositions)[0] + "."
	if moved = !p.placed() && rng.Float64() >= closeShare; moved {
		change = "Keep the subject, their look, and the medium and style, and move them into a genuinely different scene: replace the place, activity, light and framing with these, choosing another as specific where one clashes with the subject. " +
			prompts.SceneCues(rng, []prompts.Scene{scene}, prompts.Lighting, prompts.Compositions)[0] + "."
	}
	return change + p.within(), moved
}

// context is the project's brief as a clip's motion writer reads it, or "" without a project.
func (p *project) context() string {
	if p == nil {
		return ""
	}
	return strings.Join(append([]string{"Dream project (" + p.Name + "):"}, p.Brief.lines()...), "\n")
}

// placed reports whether the project's brief names a place, which nothing drawn replaces.
func (p *project) placed() bool { return p != nil && prompts.NamesPlace(p.Brief.Description) }

// active reports whether the project's brief says what its subject does, which nothing drawn replaces.
func (p *project) active() bool { return p != nil && prompts.NamesActivity(p.Brief.Description) }

// within holds a change to the project's brief, or is "" without a project.
func (p *project) within() string {
	if p == nil {
		return ""
	}
	return " Stay within its project's brief, keeping any place or activity it names instead: " + radiance.Line(strings.Join(p.Brief.lines(), " "), 1000)
}

// drawOption is the option of one part of the look (key) furthest below its share of the latest
// ideas with that part, other than the last one's, its share scaled by its like rate over the
// latest liked or passed ideas; an accepted idea counts for neither. It is "" where there is none to
// draw.
func drawOption(ctx context.Context, tx *sql.Tx, account int64, key string, options []prompts.Option[string], rng *rand.Rand) (string, error) {
	if len(options) == 0 {
		return "", nil
	}
	recent, err := column(ctx, tx, `SELECT inputs->>?2 FROM dream_cards WHERE account_id=?1 AND kind='image' AND status!='withdrawn'
		AND inputs->>?2 IS NOT NULL ORDER BY id DESC LIMIT ?3`, account, key, varietyHistory)
	if err != nil {
		return "", err
	}
	rows, err := tx.QueryContext(ctx, `SELECT v,sum(liked),count(*)
		FROM (SELECT c.inputs->>?2 v,EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='like') liked,
		EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='keep') kept
		FROM dream_cards c WHERE account_id=?1 AND status='decided' AND decided_by='you' AND inputs->>?2 IS NOT NULL
		AND pass_reason IN ('','taste','skip') ORDER BY id DESC LIMIT ?3) WHERE liked OR NOT kept GROUP BY 1`, account, key, judgedIdeas)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	rates := map[string]tally{}
	for rows.Next() {
		var name string
		var t tally
		if err := rows.Scan(&name, &t.liked, &t.total); err != nil {
			return "", err
		}
		rates[name] = t
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	if len(recent) > 0 && len(options) > 1 {
		options = slices.DeleteFunc(slices.Clone(options), func(o prompts.Option[string]) bool { return o.Value == recent[0] })
	}
	// Drop options liked poorly once enough judged ideas back them, unless all do.
	if good := slices.DeleteFunc(slices.Clone(options), func(o prompts.Option[string]) bool {
		t := rates[o.Value]
		return t.total >= 5 && float64(t.liked)/float64(t.total) < 0.25
	}); len(good) > 0 {
		options = good
	}
	return prompts.Balanced(options, recent, func(v string) float64 {
		r := rates[v].rate()
		return r * r
	}, rng), nil
}
