package ideas

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
)

// Diversity is how varied a set of ideas or prompts is. It only measures, so tests and evaluations can
// catch writers settling on one scene.
type Diversity struct {
	// Alike is the average likeness of every two texts, from 0 to 1.
	Alike float64
	// Openings is the share that open with the same words as an earlier one, and Motifs the words, but
	// for the request's own, that at least half of them share.
	Openings float64
	Motifs   []string
	// Kept is the share of the texts that nearly copy neither another nor recent work.
	Kept float64
}

// openingWords is how many first words make one opening.
const openingWords = 4

// Measure is the diversity of texts written for a brief.
func (c Compiler) Measure(ctx context.Context, b Brief, texts []string) Diversity {
	if len(texts) == 0 {
		return Diversity{}
	}
	var d Diversity
	pairs, opened := 0, map[string]bool{}
	for i, text := range texts {
		for j := range i {
			d.Alike += prompts.Likeness(text, texts[j], b.Request)
			pairs++
		}
		words := strings.Fields(strings.ToLower(text))
		opening := strings.Join(words[:min(openingWords, len(words))], " ")
		if opened[opening] {
			d.Openings += 1 / float64(len(texts))
		}
		opened[opening] = true
	}
	if pairs > 0 {
		d.Alike /= float64(pairs)
	}
	d.Motifs = prompts.Recurring(texts, b.Request)
	copies, _ := c.Copies(ctx, b, texts)
	d.Kept = 1 - float64(len(copies))/float64(len(texts))
	return d
}
