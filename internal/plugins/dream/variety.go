package dream

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"

	"github.com/maxexcloo/studio/internal/prompts"
)

// A new image idea draws its look from these, in each the option furthest below its share of
// Dream's latest ideas and never the last idea's, so ideas don't settle into one look. An option's
// share follows how well ideas with it keep.
var (
	ideaMedia    = shared(prompts.Media, "a photograph")
	ideaFramings = shared(prompts.Compositions)
	ideaLighting = shared(prompts.Lighting)
	ideaPalettes = shared(prompts.Palettes)
	ideaSettings = shared(prompts.Settings)
	ideaMoods    = shared(prompts.Moods)
	ideaSubjects = shared(prompts.Subjects)
	ideaActions  = shared(prompts.Actions)
	// A gaze that meets the camera starts with twice the share, as it is liked most.
	ideaExpressions = shared(prompts.Expressions)
	ideaGazes       = shared(prompts.Gazes, "looking straight into the camera", "glancing back at the camera over a shoulder", "meeting the camera's eye mid-action")
	ideaTwists      = []option[string]{
		{"an impossible change of scale", 1},
		{"an object made of an unexpected material", 1},
		{"two different worlds meeting in one place", 1},
		{"an everyday moment from an unusual viewpoint", 1},
		{"nature behaving impossibly", 1},
		{"an animal or creature doing a human job", 1},
		{"a familiar place in another era", 1},
	}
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

// look is a new image idea's drawn medium, composition, action, expression, gaze, light, palette,
// setting, mood, subject, twist and person; each but the composition, expression and gaze is ""
// where the idea keeps a basis's or brief's look or draws none.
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
	// Person is the member of Taste's cast a taste idea casts, drawn or newly cast.
	Person string `json:"person,omitempty"`
}

// varietyHistory is how many of Dream's latest ideas a new one balances against, and judgedIdeas
// how many judged ideas an option's like rate reads. paletteShare of new concepts get a palette and
// twistShare a twist.
const (
	varietyHistory = 20
	judgedIdeas    = 200
	paletteShare   = .5
	twistShare     = 1. / 3
)

// drawLook draws a new idea's look for an account: a composition, expression and gaze always, an action unless a
// project's brief sets its own (brief), and the rest only where open, as a taste idea keeps its
// basis's look; a subject only where subject is true, for a new concept as far as its exploration
// level strays.
func drawLook(ctx context.Context, tx *sql.Tx, account int64, open, brief, subject bool, rng *rand.Rand) (look, error) {
	var l look
	var err error
	if l.Framing, err = drawOption(ctx, tx, account, "framing", ideaFramings, rng); err != nil {
		return l, err
	}
	if !brief {
		if l.Action, err = drawOption(ctx, tx, account, "action", ideaActions, rng); err != nil {
			return l, err
		}
	}
	if l.Expression, err = drawOption(ctx, tx, account, "expression", ideaExpressions, rng); err != nil {
		return l, err
	}
	if l.Gaze, err = drawOption(ctx, tx, account, "gaze", ideaGazes, rng); err != nil {
		return l, err
	}
	if !open {
		return l, nil
	}
	if l.Medium, err = drawOption(ctx, tx, account, "medium", ideaMedia, rng); err != nil {
		return l, err
	}
	if l.Lighting, err = drawOption(ctx, tx, account, "lighting", ideaLighting, rng); err != nil {
		return l, err
	}
	if l.Setting, err = drawOption(ctx, tx, account, "setting", ideaSettings, rng); err != nil {
		return l, err
	}
	if l.Mood, err = drawOption(ctx, tx, account, "mood", ideaMoods, rng); err != nil {
		return l, err
	}
	if subject {
		if l.Subject, err = drawOption(ctx, tx, account, "subject", ideaSubjects, rng); err != nil {
			return l, err
		}
	}
	if rng.Float64() < paletteShare {
		if l.Palette, err = drawOption(ctx, tx, account, "palette", ideaPalettes, rng); err != nil {
			return l, err
		}
	}
	if rng.Float64() < twistShare {
		l.Twist, err = drawOption(ctx, tx, account, "twist", ideaTwists, rng)
	}
	return l, err
}

// drawOption is the option of one part of the look (key) furthest below its share of the latest
// ideas with that part, other than the last one's, its share scaled by its like rate over the
// latest liked or passed ideas; an accepted idea counts for neither.
func drawOption(ctx context.Context, tx *sql.Tx, account int64, key string, options []option[string], rng *rand.Rand) (string, error) {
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
	if len(recent) > 0 {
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
