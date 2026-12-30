package learn

import (
	"cmp"
	"context"
	"database/sql"
	"maps"
	"math"
	"slices"

	"github.com/maxexcloo/studio/internal/store/items"
)

const (
	// A project's latest SameWindow results converge when their pairs look more alike than the
	// SameWindow before them by sameRise of those pairs' spread (standard deviations), so the
	// measure holds whatever embedding model made the vectors. Each window counts from sameRead
	// results; SameShown are the evidence, the recent results most often closer than sameTop of
	// the earlier pairs.
	SameWindow = 40
	sameRise   = 1.5
	sameRead   = 10
	SameShown  = 4
	sameTop    = .9
)

// Alike answers the most repeated of the latest images a query lists, newest first with their
// vectors, when they look more alike than those before them, and nothing otherwise.
func Alike(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	vectors := map[int64][]float32{}
	for rows.Next() {
		var id int64
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		ids, vectors[id] = append(ids, id), items.DecodeVector(raw)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	recent, earlier := ids[:min(len(ids), SameWindow)], ids[min(len(ids), SameWindow):]
	if len(recent) < sameRead || len(earlier) < sameRead {
		return nil, nil
	}
	before := pairScores(earlier, vectors)
	mean, spread := meanAndSpread(before)
	if now, _ := meanAndSpread(pairScores(recent, vectors)); now < mean+sameRise*spread || now <= mean {
		return nil, nil
	}
	slices.Sort(before)
	cut := before[int(sameTop*float64(len(before)-1))]
	partners := map[int64]int{}
	for i, a := range recent {
		for _, b := range recent[i+1:] {
			if score, ok := likeness([]int64{a, b}, vectors); ok && score >= cut {
				partners[a]++
				partners[b]++
			}
		}
	}
	most := slices.Collect(maps.Keys(partners))
	slices.SortFunc(most, func(a, b int64) int { return cmp.Or(partners[b]-partners[a], cmp.Compare(b, a)) })
	return most[:min(len(most), SameShown)], nil
}

// pairScores is how alike each pair of the results looks.
func pairScores(ids []int64, vectors map[int64][]float32) []float64 {
	var scores []float64
	for i, a := range ids {
		for _, b := range ids[i+1:] {
			if score, ok := likeness([]int64{a, b}, vectors); ok {
				scores = append(scores, score)
			}
		}
	}
	return scores
}

func meanAndSpread(values []float64) (float64, float64) {
	if len(values) == 0 {
		return 0, 0
	}
	var sum, squares float64
	for _, v := range values {
		sum += v
	}
	mean := sum / float64(len(values))
	for _, v := range values {
		squares += (v - mean) * (v - mean)
	}
	return mean, math.Sqrt(squares / float64(len(values)))
}

// likeness is how alike a set of images' least alike pair looks, by cosine similarity of their unit
// vectors; ok is false until every image has one.
func likeness(ids []int64, vectors map[int64][]float32) (float64, bool) {
	least := math.Inf(1)
	for i, a := range ids {
		for _, b := range ids[i+1:] {
			x, y := vectors[a], vectors[b]
			if x == nil || y == nil || len(x) != len(y) {
				return 0, false
			}
			least = min(least, items.Dot(x, y))
		}
	}
	return least, len(ids) >= 2
}
