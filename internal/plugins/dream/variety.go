package dream

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// shared are an axis's values as options of equal share, but twice the share for each of heavier.
func shared(axis prompts.Axis, heavier ...string) []option[string] {
	out := make([]option[string], len(axis.Values))
	for i, v := range axis.Values {
		out[i] = option[string]{v, 1}
		if slices.Contains(heavier, v) {
			out[i].share = 2
		}
	}
	return out
}

// mediaOptions builds weighted media choices from the first n entries of prompts.Media.Values,
// keeping photograph and cinematic film still weighted higher than secondary formats.
func mediaOptions(n int) []option[string] {
	n = min(n, len(prompts.Media.Values))
	out := make([]option[string], n)
	for i, v := range prompts.Media.Values[:n] {
		share := 1.0
		switch i {
		case 0:
			share = 3
		case 1:
			share = 2
		}
		out[i] = option[string]{v, share}
	}
	return out
}

// photoMedia are photographic and cinematic media used when an account's taste leans photographic.
var photoMedia = mediaOptions(4)

// baseMedia are realistic and classic artistic media for accounts without craft/illustration likes,
// leaving out novelty craft formats (miniatures, pixel art, dioramas, collages, printmaking).
var baseMedia = mediaOptions(8)

// lists are what a new image idea draws its look from, by the part they fill.
var lists = map[string][]option[string]{
	"framing":    shared(prompts.Compositions),
	"expression": shared(prompts.Expressions),
	"gaze":       shared(prompts.Gazes),
	"lighting":   shared(prompts.Lighting),
	"mood":       shared(prompts.Moods),
	"palette":    shared(prompts.Palettes),
	"medium":     shared(prompts.Media, "a photograph"),
	"subject":    shared(prompts.Subjects),
	"twist": {
		{"an impossible change of scale", 1},
		{"an object made of an unexpected material", 1},
		{"two different worlds meeting in one place", 1},
		{"an everyday moment from an unusual viewpoint", 1},
		{"nature behaving impossibly", 1},
		{"an animal or creature doing a human job", 1},
		{"a familiar place in another era", 1},
	},
}

// look is a new image idea's drawn medium, composition, action, expression, gaze, light, palette,
// setting, mood, subject, twist and person; each is "" where the idea keeps a basis's or brief's look
// or draws none.
type look struct {
	Medium  string `json:"medium,omitempty"`
	Framing string `json:"framing,omitempty"`
	Action  string `json:"action,omitempty"`
	// Expression and Gaze are how a person in the idea looks and where, played to fit the moment.
	Expression string `json:"expression,omitempty"`
	Gaze       string `json:"gaze,omitempty"`
	Lighting   string `json:"lighting,omitempty"`
	Palette    string `json:"palette,omitempty"`
	Setting    string `json:"setting,omitempty"`
	Mood       string `json:"mood,omitempty"`
	Subject    string `json:"subject,omitempty"`
	Twist      string `json:"twist,omitempty"`
	// Person is the member of Taste's cast an idea casts, drawn or newly cast.
	Person string `json:"person,omitempty"`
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

// mediumPool picks the medium options suited to the account's taste: photographic-heavy taste stays
// within photographic and cinematic media, taste with art/craft/illustration likes gets the full
// catalogue, and accounts without likes start on baseMedia (excluding novelty craft formats).
func mediumPool(liked []taste.Liked, steering []string) []option[string] {
	var photoHits, artHits, craftHits int
	check := func(text string) {
		lower := strings.ToLower(text)
		for _, w := range []string{"photo", "photograph", "35mm", "candid", "smartphone", "film still", "camera", "dslr", "analog", "live-action"} {
			if strings.Contains(lower, w) {
				photoHits++
				break
			}
		}
		for _, w := range []string{"painting", "watercolor", "gouache", "illustration", "anime", "3d render", "oil ", "acrylic", "cel animation"} {
			if strings.Contains(lower, w) {
				artHits++
				break
			}
		}
		for _, w := range []string{"linocut", "woodcut", "risograph", "screen-print", "diorama", "miniature", "needle-felted", "clay", "pixel art", "collage", "paper-cut"} {
			if strings.Contains(lower, w) {
				craftHits++
				break
			}
		}
	}
	for _, l := range liked {
		check(l.Prompt)
	}
	for _, line := range steering {
		check(line)
	}
	switch {
	case craftHits > 0:
		return lists["medium"]
	case len(liked) >= 3 && photoHits >= len(liked)/2 && artHits == 0:
		return photoMedia
	default:
		return baseMedia
	}
}

// drawLook draws a new idea's look from the lists, in each the option furthest below its
// share of Dream's latest ideas and never the last idea's, leaving out any matching avoid, so
// ideas don't settle into one look: a composition, a scene (newScenes) and lighting always, which a
// project's brief overrules where it sets its own; expression and gaze optionally when the action
// does not already fix the face; and medium, mood, palette, subject and twist only where open.
func drawLook(ctx context.Context, tx *sql.Tx, account int64, open, subject, exploratory bool, liked []taste.Liked, steering, avoid []string, rng *rand.Rand) (look, error) {
	var l look
	var err error
	drawFrom := func(id string, options []option[string], into *string) {
		if err != nil {
			return
		}
		if len(avoid) > 0 {
			options = slices.DeleteFunc(slices.Clone(options), func(o option[string]) bool {
				return excluded(o.value, avoid)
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
	drawFrom("medium", mediumPool(liked, steering), &l.Medium)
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
		strings.TrimPrefix(prompts.Cues(rng, 1, prompts.Lighting, prompts.Compositions)[0], "1. ") + "."
	if moved = !p.placed() && rng.Float64() >= closeShare; moved {
		change = "Keep the subject, their look, and the medium and style, and move them into a genuinely different scene: replace the place, activity, light and framing with these, choosing another as specific where one clashes with the subject. " +
			strings.TrimPrefix(prompts.SceneCues(rng, []prompts.Scene{scene}, prompts.Lighting, prompts.Compositions)[0], "1. ") + "."
	}
	return change + p.within(), moved
}

// placed reports whether the project's brief names a place, which nothing drawn replaces.
func (p *project) placed() bool { return p != nil && prompts.NamesPlace(p.Brief.Description) }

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
func drawOption(ctx context.Context, tx *sql.Tx, account int64, key string, options []option[string], rng *rand.Rand) (string, error) {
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
		options = slices.DeleteFunc(slices.Clone(options), func(o option[string]) bool { return o.value == recent[0] })
	}
	// Drop options liked poorly once enough judged ideas back them, unless all do.
	if good := slices.DeleteFunc(slices.Clone(options), func(o option[string]) bool {
		t := rates[o.value]
		return t.total >= 5 && float64(t.liked)/float64(t.total) < 0.25
	}); len(good) > 0 {
		options = good
	}
	return balanced(options, recent, func(v string) float64 {
		r := rates[v].rate()
		return r * r
	}, rng), nil
}
