package dream

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"
)

// A new image idea draws its look from these, in each the option furthest below its share of
// Dream's latest ideas and never the last idea's, so ideas don't settle into one look. An option's
// share follows how well ideas with it keep.
var (
	ideaMedia = []option[string]{
		{"a photograph", 2},
		{"a cinematic film still", 1},
		{"a black-and-white photograph", 1},
		{"a fine-art analog photograph with film grain", 1},
		{"an oil or acrylic painting", 1},
		{"a watercolor or gouache illustration", 1},
		{"a 3D render", 1},
		{"an anime illustration", 1},
		{"a screen-print or risograph poster", 1},
		{"a linocut or woodcut print", 1},
		{"a paper-cut diorama", 1},
		{"a needle-felted or clay miniature", 1},
		{"isometric pixel art", 1},
		{"late-1980s hand-drawn cel animation", 1},
		{"a mixed-media collage", 1},
	}
	ideaFramings = []option[string]{
		{"a wide view that sets the subject in its surroundings", 1},
		{"a close-up", 1},
		{"an overhead view", 1},
		{"a low angle looking up", 1},
		{"a silhouette against the light", 1},
		{"an off-center subject with generous negative space", 1},
		{"a medium shot at eye level", 1},
		{"a view through a foreground frame, such as a doorway, window or foliage", 1},
	}
	ideaLighting = []option[string]{
		{"golden-hour sunlight", 1},
		{"blue-hour twilight", 1},
		{"neon light at night", 1},
		{"soft overcast daylight", 1},
		{"hard midday sun with crisp shadows", 1},
		{"candlelight or firelight", 1},
		{"strong rim light that outlines the subject", 1},
		{"direct on-camera flash at night", 1},
	}
	ideaPalettes = []option[string]{
		{"a two-color palette", 1},
		{"muted, faded analog tones", 1},
		{"a saturated complementary color pair", 1},
		{"monochrome with one accent color", 1},
	}
	ideaTwists = []option[string]{
		{"an impossible change of scale", 1},
		{"an object made of an unexpected material", 1},
		{"two different worlds meeting in one place", 1},
		{"an everyday moment from an unusual viewpoint", 1},
		{"nature behaving impossibly", 1},
		{"an animal or creature doing a human job", 1},
		{"a familiar place in another era", 1},
	}
)

// look is a new image idea's drawn medium, composition, light, palette and twist; each but the
// composition is "" where the idea keeps a basis's or brief's look or draws none.
type look struct {
	Medium   string `json:"medium,omitempty"`
	Framing  string `json:"framing,omitempty"`
	Lighting string `json:"lighting,omitempty"`
	Palette  string `json:"palette,omitempty"`
	Twist    string `json:"twist,omitempty"`
}

// varietyHistory is how many of Dream's latest ideas a new one balances against, and judgedIdeas
// how many judged ideas an option's keep rate reads. paletteShare of new concepts get a palette and
// twistShare a twist.
const (
	varietyHistory = 20
	judgedIdeas    = 200
	paletteShare   = .5
	twistShare     = 1. / 3
)

// drawLook draws a new idea's look for an account: only a composition where open is false, as a
// taste idea keeps its basis's look and a project's brief sets its own.
func drawLook(ctx context.Context, tx *sql.Tx, account int64, open bool, rng *rand.Rand) (look, error) {
	var l look
	var err error
	if l.Framing, err = drawOption(ctx, tx, account, "framing", ideaFramings, rng); err != nil || !open {
		return l, err
	}
	if l.Medium, err = drawOption(ctx, tx, account, "medium", ideaMedia, rng); err != nil {
		return l, err
	}
	if l.Lighting, err = drawOption(ctx, tx, account, "lighting", ideaLighting, rng); err != nil {
		return l, err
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
// ideas with that part, other than the last one's, its share scaled by its keep rate over the
// latest judged ideas, where a like counts twice.
func drawOption(ctx context.Context, tx *sql.Tx, account int64, key string, options []option[string], rng *rand.Rand) (string, error) {
	recent, err := column(ctx, tx, `SELECT inputs->>?2 FROM dream_cards WHERE account_id=?1 AND kind='image' AND status!='withdrawn'
		AND inputs->>?2 IS NOT NULL ORDER BY id DESC LIMIT ?3`, account, key, varietyHistory)
	if err != nil {
		return "", err
	}
	rows, err := tx.QueryContext(ctx, `SELECT v,sum(CASE WHEN liked THEN 2 WHEN kept THEN 1 ELSE 0 END),sum(CASE WHEN liked THEN 2 ELSE 1 END)
		FROM (SELECT c.inputs->>?2 v,EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='like') liked,
		EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice='keep') kept
		FROM dream_cards c WHERE account_id=?1 AND status='decided' AND decided_by='you' AND inputs->>?2 IS NOT NULL
		AND pass_reason IN ('','taste','skip') ORDER BY id DESC LIMIT ?3) GROUP BY 1`, account, key, judgedIdeas)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	rates := map[string]tally{}
	for rows.Next() {
		var name string
		var t tally
		if err := rows.Scan(&name, &t.kept, &t.total); err != nil {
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
	// Drop options that keep poorly once enough judged ideas back them, unless all do.
	if good := slices.DeleteFunc(slices.Clone(options), func(o option[string]) bool {
		t := rates[o.value]
		return t.total >= 5 && float64(t.kept)/float64(t.total) < 0.25
	}); len(good) > 0 {
		options = good
	}
	return balanced(options, recent, func(v string) float64 {
		r := rates[v].rate()
		return r * r
	}, rng), nil
}
