package gallery

import (
	"cmp"
	"context"
	"maps"
	"slices"
)

const (
	// bestRatings is how many likes, and how many dislikes, Best First needs to tell them apart.
	bestRatings = 10
	// wildcardEvery is how often Best First deals an item from the lower half of its order.
	wildcardEvery = 8
	// nearDuplicate is how far apart two items look nearly the same, as a share of how far apart the
	// account's usually are, so it holds whatever embedding model made the vectors.
	nearDuplicate = .25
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
	ranked, rest, _, err := s.rank(ctx, account, ids)
	return append(withWildcards(ranked), rest...), err
}

// Best is up to n of an account's items, given newest first: those Best First puts highest, without
// its wildcards or any that looks nearly the same as one before it.
func (s *Service) Best(ctx context.Context, account int64, ids []int64, n int) ([]int64, error) {
	if !s.FindsSimilar() {
		return ids[:min(len(ids), n)], nil
	}
	ranked, rest, of, err := s.rank(ctx, account, ids)
	if err != nil {
		return nil, err
	}
	var typical float32
	if middle := mean(of, slices.Collect(maps.Keys(of))); middle != nil {
		// The square of the mean of unit vectors is how alike two of them are on average.
		typical = dot(middle, middle)
	}
	var out []int64
	for _, id := range append(ranked, rest...) {
		if len(out) == n {
			break
		}
		vector := of[id]
		if vector == nil || !slices.ContainsFunc(out, func(other int64) bool {
			return of[other] != nil && 1-dot(vector, of[other]) < nearDuplicate*(1-typical)
		}) {
			out = append(out, id)
		}
	}
	return out, nil
}

// rank splits items into those it can score, best first, and the rest in their own order, with the
// account's vectors by item.
func (s *Service) rank(ctx context.Context, account int64, ids []int64) (ranked, rest []int64, of map[int64][]float32, err error) {
	known, vectors, err := s.vectors.get(ctx, s.db, account)
	if err != nil || len(vectors) == 0 {
		return nil, ids, nil, err
	}
	size := len(vectors[len(vectors)-1])
	of = make(map[int64][]float32, len(known))
	for i, id := range known {
		if len(vectors[i]) == size {
			of[id] = vectors[i]
		}
	}
	liked, disliked, err := s.db.Rated(ctx, account)
	if err != nil || len(liked) < bestRatings || len(disliked) < bestRatings {
		return nil, ids, of, err
	}
	// Closeness to the mean of a set is the mean closeness to its items.
	toward, away := mean(of, liked), mean(of, disliked)
	if toward == nil || away == nil {
		return nil, ids, of, nil
	}
	scores := make([]scored, 0, len(ids))
	for _, id := range ids {
		if vector, ok := of[id]; ok {
			scores = append(scores, scored{id, dot(vector, toward) - dot(vector, away)})
		} else {
			rest = append(rest, id)
		}
	}
	slices.SortStableFunc(scores, func(a, b scored) int { return cmp.Compare(b.score, a.score) })
	ranked = make([]int64, len(scores))
	for i, item := range scores {
		ranked[i] = item.id
	}
	return ranked, rest, of, nil
}

// mean is the mean vector of those items that have one, nil for none.
func mean(of map[int64][]float32, ids []int64) []float32 {
	var sum []float32
	var n float32
	for _, id := range ids {
		if vector, ok := of[id]; ok {
			n++
			if sum == nil {
				sum = make([]float32, len(vector))
			}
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
