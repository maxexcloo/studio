package prompts

import "math/rand/v2"

// Option is one value a draw may take, with its target share.
type Option[T comparable] struct {
	Value T
	Share float64
}

// Even are values as options of equal share.
func Even(values []string) []Option[string] {
	out := make([]Option[string], len(values))
	for i, v := range values {
		out[i] = Option[string]{v, 1}
	}
	return out
}

// Balanced is the option furthest below its target share among the recent values, ties drawn at
// random; weight, where given, scales an option's target share.
func Balanced[T comparable](options []Option[T], recent []T, weight func(T) float64, rng *rand.Rand) T {
	share := func(o Option[T]) float64 {
		if weight == nil {
			return o.Share
		}
		return o.Share * weight(o.Value)
	}
	var total float64
	for _, o := range options {
		total += share(o)
	}
	behind := func(o Option[T]) float64 {
		n := 0
		for _, v := range recent {
			if v == o.Value {
				n++
			}
		}
		return share(o)/total*float64(len(recent)+1) - float64(n)
	}
	var tied []T
	most := behind(options[0])
	for _, o := range options {
		switch b := behind(o); {
		case b > most+1e-9:
			most, tied = b, []T{o.Value}
		case b > most-1e-9:
			tied = append(tied, o.Value)
		}
	}
	return tied[rng.IntN(len(tied))]
}
