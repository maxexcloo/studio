package dream

import (
	"context"
	"database/sql"
	"math/rand/v2"
)

// A new image idea draws a medium and a composition, each the one furthest below its share of
// Dream's latest ideas, so ideas don't settle into one look or framing. A medium's share follows
// how well ideas in it keep.
var (
	ideaMedia = []option[string]{
		{"a photograph", 3},
		{"a cinematic film still", 2},
		{"a black-and-white photograph", 1},
		{"an oil or acrylic painting", 1},
		{"a watercolor or gouache illustration", 1},
		{"a 3D render", 1},
		{"an anime or manga illustration", 1},
		{"a graphic poster or print", 1},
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
)

// varietyHistory is how many of Dream's latest ideas a new one balances against, and judgedIdeas
// how many judged ideas a medium's keep rate reads.
const (
	varietyHistory = 20
	judgedIdeas    = 200
)

// drawLook draws a new idea's medium and composition for an account; medium is "" where wanted is
// false, as a taste idea keeps its basis's look and a project's brief sets its own.
func drawLook(ctx context.Context, tx *sql.Tx, account int64, wanted bool, rng *rand.Rand) (medium, framing string, err error) {
	recent := func(key string) ([]string, error) {
		return column(ctx, tx, `SELECT inputs->>?2 FROM dream_cards WHERE account_id=?1 AND kind='image' AND status!='withdrawn'
			AND inputs->>?2 IS NOT NULL ORDER BY id DESC LIMIT ?3`, account, key, varietyHistory)
	}
	framings, err := recent("framing")
	if err != nil {
		return "", "", err
	}
	framing = balanced(ideaFramings, framings, nil, rng)
	if !wanted {
		return "", framing, nil
	}
	media, err := recent("medium")
	if err != nil {
		return "", "", err
	}
	rows, err := tx.QueryContext(ctx, `SELECT c.inputs->>'medium',count(CASE WHEN EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id
		AND m.choice IN ('keep','like')) THEN 1 END),count(*) FROM (SELECT * FROM dream_cards WHERE account_id=? AND status='decided'
		AND decided_by='you' AND inputs->>'medium' IS NOT NULL AND pass_reason IN ('','taste','skip') ORDER BY id DESC LIMIT ?) c GROUP BY 1`, account, judgedIdeas)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	rates := map[string]tally{}
	for rows.Next() {
		var name string
		var t tally
		if err := rows.Scan(&name, &t.kept, &t.total); err != nil {
			return "", "", err
		}
		rates[name] = t
	}
	if err := rows.Err(); err != nil {
		return "", "", err
	}
	medium = balanced(ideaMedia, media, func(m string) float64 { return rates[m].rate() }, rng)
	return medium, framing, nil
}
