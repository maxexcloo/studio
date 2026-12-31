package ideas

import (
	"context"
	"slices"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/wording"
)

// tasteWeight is taste's share of an idea's score against its distance from recent work and the ideas
// already kept. Every idea was named for the person's taste already, so distance decides and taste
// settles near ties: at a quarter, one twice as close to their likes still loses to one a third
// further from what they have.
const tasteWeight = 0.25

// shownThemes is how many of the person's themes each way ideas are compared with.
const shownThemes = 12

// alike is how like one another a set of texts are: by meaning, or by words.
type alike func(i, j int) float64

// comparing readies texts to be compared, by meaning where there is an embedding model and otherwise
// by their words, saying which model compares them or why none does. The first own of them are ideas of
// what request asks for: its words tell none of those from other work, as any idea of it has them, but
// do tell them apart, so of a cat, a dog and another cat asked for by name the dog is kept.
//
// Embedding models differ in how alike they find any two texts, so a likeness is measured from the
// average of the set: 0 is no more alike than usual, 1 the same.
func (c Compiler) comparing(ctx context.Context, texts []string, own int, request string) (alike, string, string) {
	vectors, why := c.vectors(ctx, texts)
	near, ok := Alike(vectors)
	if vectors != nil && !ok {
		vectors, why = nil, "The embedding model couldn't tell them apart"
	}
	if vectors == nil {
		return func(i, j int) float64 {
			if i < own && j < own {
				return wording.Likeness(texts[i], texts[j], "")
			}
			return wording.Likeness(texts[i], texts[j], request)
		}, "", why + ", so ideas were compared by words"
	}
	return near, c.Embedder, ""
}

// Alike is how alike any two of a set of embeddings are, measured from the average of the set: 0 is no
// more than usual, 1 the same. It is false where they are told apart too little to use.
func Alike(vectors [][]float32) (func(i, j int) float64, bool) {
	usual := usually(vectors)
	return func(i, j int) float64 { return max(0, (items.Dot(vectors[i], vectors[j])-usual)/(1-usual)) }, usual <= leastTold
}

// leastTold is the average likeness past which an embedding model tells a set apart too little to use.
const leastTold = 0.99

// usually is how alike any two of a set of embeddings are on average, 0 for fewer than two.
func usually(vectors [][]float32) float64 {
	var sum float64
	pairs := 0
	for i := range vectors {
		for j := range i {
			sum += items.Dot(vectors[i], vectors[j])
			pairs++
		}
	}
	return sum / float64(max(1, pairs))
}

// Select are the positions, in order, of the n candidates that spread the widest: each the furthest
// from the brief's recent work, what it is kept beside and those already kept, leaning to what the
// person likes and away from the themes they turn down (maximal marginal relevance). The earlier of two that tie is kept. compared is the
// embedding model that compared them, and lost why none did.
func (c Compiler) Select(ctx context.Context, b Brief, candidates []string, n int) (picked []int, compared, lost string) {
	if n >= len(candidates) {
		for i := range candidates {
			picked = append(picked, i)
		}
		return picked, "", ""
	}
	texts := slices.Clone(candidates)
	add := func(list []string, most, length int) (from, to int) {
		from = len(texts)
		for _, text := range list[:min(len(list), most)] {
			if text = wording.Line(text, length); text != "" {
				texts = append(texts, text)
			}
		}
		return from, len(texts)
	}
	told := 2 * gist
	if b.Opens != "" {
		told = happenedGist
	}
	made, _ := add(b.Recent, shownRecent, told)
	_, known := add(b.Beside, shownRecent, 2*gist)
	// Likeness to a shown like earns nothing: a like is a direction, and their themes already say which.
	liked, unlike := add(b.Towards, shownThemes, 2*gist)
	_, end := add(b.Away, shownThemes, 2*gist)
	// What the ideas all start from tells none of them from other work either.
	near, compared, lost := c.comparing(ctx, texts, len(candidates), b.Request+"\n"+b.Opens)
	closest := func(i, from, to int) (most float64) {
		for j := from; j < to; j++ {
			most = max(most, near(i, j))
		}
		return most
	}
	nearest, suits := make([]float64, len(candidates)), make([]float64, len(candidates))
	for i := range candidates {
		nearest[i], suits[i] = closest(i, made, known), closest(i, liked, unlike)-closest(i, unlike, end)
	}
	score := func(i int) float64 { return tasteWeight*suits[i] - (1-tasteWeight)*nearest[i] }
	for len(picked) < n {
		best := -1
		for i := range candidates {
			if !slices.Contains(picked, i) && (best < 0 || score(i) > score(best)) {
				best = i
			}
		}
		picked = append(picked, best)
		for i := range candidates {
			nearest[i] = max(nearest[i], near(i, best))
		}
	}
	slices.Sort(picked)
	return picked, compared, lost
}
