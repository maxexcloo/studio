package gallery

import (
	"cmp"
	"context"
	"slices"
)

const (
	// bestRatings is how many likes, and how many dislikes, Best First needs to tell them apart.
	bestRatings = 10
	// wildcardEvery is how often Best First deals an item from the lower half of its order.
	wildcardEvery = 8
)

// RanksBest reports whether Best First has an embedding model and enough of an account's ratings.
func (s *Service) RanksBest(ctx context.Context, account int64) (bool, error) {
	if !s.FindsSimilar() {
		return false, nil
	}
	liked, disliked, err := s.db.Rated(ctx, account)
	return len(liked) >= bestRatings && len(disliked) >= bestRatings, err
}

// best puts an account's items, given newest first, in order of how much more they look like what
// it likes than what it dislikes. Items without a vector follow in their own order, as they all do
// with too few ratings.
func (s *Service) best(ctx context.Context, account int64, ids []int64) ([]int64, error) {
	liked, disliked, err := s.db.Rated(ctx, account)
	if err != nil || len(liked) < bestRatings || len(disliked) < bestRatings {
		return ids, err
	}
	known, vectors, err := s.vectors.get(ctx, s.db, account)
	if err != nil || len(vectors) == 0 {
		return ids, err
	}
	size := len(vectors[len(vectors)-1])
	of := make(map[int64][]float32, len(known))
	for i, id := range known {
		if len(vectors[i]) == size {
			of[id] = vectors[i]
		}
	}
	// Closeness to the mean of a set is the mean closeness to its items.
	toward, away := mean(of, liked, size), mean(of, disliked, size)
	if toward == nil || away == nil {
		return ids, nil
	}
	ranked, rest := make([]scored, 0, len(ids)), []int64{}
	for _, id := range ids {
		vector, ok := of[id]
		if !ok {
			rest = append(rest, id)
			continue
		}
		var score float32
		for i, v := range vector {
			score += v * (toward[i] - away[i])
		}
		ranked = append(ranked, scored{id, score})
	}
	slices.SortStableFunc(ranked, func(a, b scored) int { return cmp.Compare(b.score, a.score) })
	order := make([]int64, len(ranked), len(ids))
	for i, item := range ranked {
		order[i] = item.id
	}
	return append(withWildcards(order), rest...), nil
}

// mean is the mean vector of those items that have one, nil for none.
func mean(of map[int64][]float32, ids []int64, size int) []float32 {
	sum, n := make([]float32, size), float32(0)
	for _, id := range ids {
		if vector, ok := of[id]; ok {
			n++
			for i, v := range vector {
				sum[i] += v
			}
		}
	}
	if n == 0 {
		return nil
	}
	for i := range sum {
		sum[i] /= n
	}
	return sum
}

// withWildcards deals an item from the lower half of an order at every eighth place, so what looks
// unlike past likes still turns up. Which ones hold from one reading to the next.
func withWildcards(order []int64) []int64 {
	wild := slices.Clone(order[len(order)/2:])
	slices.SortFunc(wild, func(a, b int64) int {
		return cmp.Or(cmp.Compare(uint32(a*2654435761), uint32(b*2654435761)), cmp.Compare(a, b))
	})
	total := len(order)
	out, dealt := make([]int64, 0, total), make(map[int64]bool, total)
	next := func(from *[]int64) {
		for len(*from) > 0 {
			id := (*from)[0]
			*from = (*from)[1:]
			if !dealt[id] {
				dealt[id] = true
				out = append(out, id)
				return
			}
		}
	}
	for len(out) < total {
		if len(out)%wildcardEvery == wildcardEvery-1 && len(wild) > 0 {
			next(&wild)
		} else {
			next(&order)
		}
	}
	return out
}
