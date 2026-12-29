package dream

import (
	"context"
	"database/sql"
	"maps"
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

// lists are what a new image idea may be offered a cue from, by the part of its look they fill.
var lists = map[string][]prompts.Option[string]{
	"framing":    prompts.Even(prompts.Compositions.Values),
	"expression": prompts.Even(prompts.Expressions.Values),
	"gaze":       prompts.Even(prompts.Gazes.Values),
	"lighting":   prompts.Even(prompts.Lighting.Values),
	"mood":       prompts.Even(prompts.Moods.Values),
	"palette":    prompts.Even(prompts.Palettes.Values),
	"medium":     weighted(prompts.Media.Values, 2),
}

// look is the cues a new image idea is offered for what its concept leaves open, and on its card
// those its prompt took up, each "" for none. Action and Setting are the scene a revisit moved to.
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
}

// judgedIdeas is how many judged ideas an option's like rate reads, sceneHistory how many of Dream's
// latest cards a new scene is drawn apart from, and mostCues the most cues an idea is offered.
const (
	judgedIdeas  = 200
	sceneHistory = 200
	mostCues     = 2
)

// drawLook draws at most mostCues cues for a new idea, each from another part of its look, leaving
// out any matching avoid. They are offered once its concept is chosen (writes), so what the person
// likes, their notes and the brief decide what it shows and a cue only fills a gap. The medium,
// palette and mood are drawn only where open, the medium from baseMedia until something is liked.
func drawLook(ctx context.Context, tx *sql.Tx, account int64, open, liked bool, avoid []string, rng *rand.Rand) (look, error) {
	var l look
	parts := map[string]*string{"framing": &l.Framing, "lighting": &l.Lighting, "expression": &l.Expression, "gaze": &l.Gaze}
	if open {
		parts["medium"], parts["palette"], parts["mood"] = &l.Medium, &l.Palette, &l.Mood
	}
	keys := slices.Sorted(maps.Keys(parts))
	rng.Shuffle(len(keys), func(i, j int) { keys[i], keys[j] = keys[j], keys[i] })
	for _, key := range keys[:rng.IntN(mostCues+1)] {
		options := lists[key]
		if key == "medium" && !liked {
			options = baseMedia
		}
		options = slices.DeleteFunc(slices.Clone(options), func(o prompts.Option[string]) bool { return excluded(o.Value, avoid) })
		value, err := drawOption(ctx, tx, account, key, options, rng)
		if err != nil {
			return l, err
		}
		*parts[key] = value
	}
	return l, nil
}

// cues are the look's as a writer reads them.
func (l look) cues() string {
	var out []string
	for _, cue := range [][2]string{{"medium", l.Medium}, {"composition", l.Framing}, {"a person's expression", l.Expression}, {"a person's gaze", l.Gaze},
		{"light", l.Lighting}, {"palette", l.Palette}, {"mood, shown rather than named", l.Mood}} {
		if cue[1] != "" {
			out = append(out, cue[0]+": "+cue[1])
		}
	}
	return strings.Join(out, "; ")
}

// took is the look with only the cues its written prompt took up, holding at least half their words,
// so Dream learns from what a picture shows rather than from what its writer passed over.
func (l look) took(prompt string) look {
	for _, cue := range []*string{&l.Medium, &l.Framing, &l.Expression, &l.Gaze, &l.Lighting, &l.Palette, &l.Mood} {
		if 2*prompts.Added(*cue, prompt) > prompts.Added(*cue, "") {
			*cue = ""
		}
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

// within holds a change to the project's brief, or is "" without a project.
func (p *project) within() string {
	if p == nil {
		return ""
	}
	return " Stay within its project's brief, keeping any place or activity it names instead: " + radiance.Line(strings.Join(p.Brief.lines(), " "), 1000)
}

// drawOption is a chance draw of one part of the look (key), each option weighed by its share and its
// like rate over the latest liked or passed ideas; an accepted idea counts for neither. It is "" where
// there is none to draw.
func drawOption(ctx context.Context, tx *sql.Tx, account int64, key string, options []prompts.Option[string], rng *rand.Rand) (string, error) {
	if len(options) == 0 {
		return "", nil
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
	// Drop options liked poorly once enough judged ideas back them, unless all do.
	if good := slices.DeleteFunc(slices.Clone(options), func(o prompts.Option[string]) bool {
		t := rates[o.Value]
		return t.total >= 5 && float64(t.liked)/float64(t.total) < 0.25
	}); len(good) > 0 {
		options = good
	}
	weight := func(o prompts.Option[string]) float64 {
		r := rates[o.Value].rate()
		return o.Share * r * r
	}
	var total float64
	for _, o := range options {
		total += weight(o)
	}
	at := rng.Float64() * total
	for _, o := range options {
		if at -= weight(o); at < 0 {
			return o.Value, nil
		}
	}
	return options[len(options)-1].Value, nil
}
