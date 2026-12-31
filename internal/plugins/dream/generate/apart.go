package generate

import (
	"database/sql"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// An idea follows a like that Dream hasn't followed lately: of drawnLikes drawn from what the person likes, the
// one whose picture looks least like the latestMade pictures Dream made last. The draw keeps a lone oddity from
// always leading, and the comparison uses the vectors Studio already keeps.
const (
	drawnLikes = 24
	latestMade = 40
)

// leastFollowed are up to n of liked, the least like what Dream lately made first, each after it also unlike
// those before it. One without a vector comes only after all that have one.
func (b builder) leastFollowed(liked []taste.Liked, n int) ([]taste.Liked, error) {
	drawn := slices.Clone(prompts.Sample(b.rng, liked, drawnLikes))
	// In no order, so where nothing has a vector the best liked don't always lead.
	b.rng.Shuffle(len(drawn), func(i, j int) { drawn[i], drawn[j] = drawn[j], drawn[i] })
	made, err := b.vectors(`SELECT m.id,v.vector FROM media m JOIN media_vectors v ON v.media_id=m.id
		WHERE m.account_id=? AND m.kind='image' AND m.origin='dream' ORDER BY m.id DESC LIMIT ?`, b.account.ID, latestMade)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(drawn))
	for i, l := range drawn {
		ids[i] = l.ID
	}
	list, _ := json.Marshal(ids)
	shown, err := b.vectors("SELECT media_id,vector FROM media_vectors WHERE media_id IN (SELECT value FROM json_each(?))", string(list))
	if err != nil {
		return nil, err
	}
	// closest is how like the nearest of what was made or chosen each looks.
	closest := make([]float64, len(drawn))
	near := func(i int, to []float32) {
		if own := shown[drawn[i].ID]; len(own) > 0 && len(own) == len(to) {
			closest[i] = max(closest[i], items.Dot(own, to))
		}
	}
	for i := range drawn {
		if len(shown[drawn[i].ID]) == 0 {
			closest[i] = 2
		}
		for _, vector := range made {
			near(i, vector)
		}
	}
	var out []taste.Liked
	taken := make([]bool, len(drawn))
	for len(out) < min(n, len(drawn)) {
		best := -1
		for i := range drawn {
			if !taken[i] && (best < 0 || closest[i] < closest[best]) {
				best = i
			}
		}
		out, taken[best] = append(out, drawn[best]), true
		for i := range drawn {
			near(i, shown[drawn[best].ID])
		}
	}
	return out, nil
}

// vectors are the vectors a query lists by item.
func (b builder) vectors(query string, args ...any) (map[int64][]float32, error) {
	rows, err := b.tx.QueryContext(b.ctx, query, args...)
	if err != nil {
		return nil, err
	}
	out := map[int64][]float32{}
	_, err = database.Collect(rows, func(rows *sql.Rows) (none struct{}, err error) {
		var id int64
		var raw []byte
		if err = rows.Scan(&id, &raw); err == nil {
			out[id] = items.DecodeVector(raw)
		}
		return none, err
	})
	return out, err
}
