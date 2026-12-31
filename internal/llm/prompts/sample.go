package prompts

import "math/rand/v2"

// Sample is up to n of items drawn at random, in their order, so a long list rotates.
func Sample[T any](rng *rand.Rand, items []T, n int) []T {
	if len(items) <= n {
		return items
	}
	picked := map[int]bool{}
	for _, i := range rng.Perm(len(items))[:n] {
		picked[i] = true
	}
	out := make([]T, 0, n)
	for i, item := range items {
		if picked[i] {
			out = append(out, item)
		}
	}
	return out
}
