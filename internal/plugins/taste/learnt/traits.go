package learnt

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/wording"
)

// How many of each kind of learnt trait show.
var traitLimits = map[string]int{"words": 12, "models": 8, "loras": 8, "shapes": 6, "tags": 12}

// steer applies the person's preferences to training samples: a subject they never want teaches
// no liking; a liked result with a liked model, LoRA, shape or tag counts at least as much as the
// best liked result plus one more, and one only made doubles; with a disliked one it keeps a quarter. Words and text steer
// only the text writers.
func steer(samples []sample, p preferences.Preferences, f taste.Facts) {
	top := 1.0
	for _, item := range samples {
		top = max(top, item.weight)
	}
	marked := func(item sample, s taste.Side) bool {
		values := item.values(f)
		return slices.ContainsFunc(s.Refs, func(r taste.Ref) bool { return taste.HasFold(values[r.Kind], r.ID) })
	}
	for i := range samples {
		item := &samples[i]
		if item.weight <= 0 {
			continue
		}
		switch {
		case item.excluded(p, f):
			item.weight = 0
		case marked(*item, p.Likes):
			if item.made {
				item.weight *= 2
			} else {
				item.weight += top
			}
		case marked(*item, p.Dislikes):
			item.weight *= taste.LessWeight
		}
	}
}

// A trait is a learnt theme (themes.go), word, model, LoRA, shape or tag.
type trait struct {
	Name string `json:"name"`
	// ModelName is a model as people read it.
	ModelName string  `json:"modelName,omitempty"`
	Kind      string  `json:"kind"`
	Score     float64 `json:"score"`
	// example is a text that stands for a theme.
	example string
}

// Words and tags are learnt by lift: how much more they were liked than the account's results as a
// whole, so what most prompts hold whatever the verdict teaches nothing. Places and activities are
// learnt as any other word is; what keeps new work moving is that writers see a fresh draw of them.
const (
	// liftPrior is how many undecided results the account's own rate starts from.
	liftPrior = 10
	// A word or tag counts once a twentieth of the results hold it, or liftLeast of them.
	liftLeast = 10
	liftShare = 20
)

// lifted replaces each word's and tag's weight with its lift, leaving out those in too few results
// and those whose verdicts and lift disagree. Size is each trait's weight without its sign, and
// seen how many results had it.
func lifted(weights, size map[[2]string]float64, seen map[[2]string]int, samples []sample) {
	var net, total float64
	for _, item := range samples {
		net += item.weight
		total += math.Abs(item.weight)
	}
	usual := net / (total + liftPrior)
	least := min(liftLeast, 1+len(samples)/liftShare)
	for name, w := range weights {
		if name[1] != "words" && name[1] != "tags" {
			continue
		}
		lift := w - usual*size[name]
		if seen[name] < least || w*lift <= 0 {
			delete(weights, name)
			continue
		}
		weights[name] = lift
	}
}

// traits scores what the samples had, steered by the person's references: a liked model, LoRA,
// shape or tag scores at least as well as the best of its kind plus that again, and a disliked one keeps a
// quarter of what it earned. Liked lists each kind's best within its limit; disliked the eight
// that most lean away. Words and tags score their lift.
func traits(samples []sample, p preferences.Preferences) (liked, disliked []trait) {
	return traitsWithin(samples, p, traitLimits)
}

// withoutWords are limits that teach no words or tags, which themes stand in for.
func withoutWords(limits map[string]int) map[string]int {
	limits = maps.Clone(limits)
	delete(limits, "words")
	delete(limits, "tags")
	return limits
}

// traitsWithin is traits with its own limits on how many of each kind are liked; a kind without one
// isn't learnt.
func traitsWithin(samples []sample, p preferences.Preferences, limits map[string]int) (liked, disliked []trait) {
	weights, size, seen := map[[2]string]float64{}, map[[2]string]float64{}, map[[2]string]int{}
	for _, item := range samples {
		names := map[[2]string]bool{}
		for kind, values := range item.values(taste.Facts{}) {
			// Only words, models, LoRAs, shapes and tags are learnt; the rest steer samples.
			if traitLimits[kind] == 0 {
				continue
			}
			for _, v := range values {
				names[[2]string{v, kind}] = true
			}
		}
		// Words come from what a prompt describes, not the format Studio writes around it.
		for word := range phrases.WordsIn(wording.Truncate(h3.Descriptive(item.prompt)+" "+item.title+" "+item.tags, 1600)) {
			names[[2]string{word, "words"}] = true
		}
		for name := range names {
			weights[name] += item.weight
			size[name] += math.Abs(item.weight)
			seen[name]++
		}
	}
	lifted(weights, size, seen, samples)
	for _, kind := range []string{"loras", "models", "shapes", "tags"} {
		top := 1.0
		for name, w := range weights {
			if name[1] == kind {
				top = max(top, w)
			}
		}
		for _, v := range p.Likes.IDs(kind) {
			found := false
			for name, w := range weights {
				if name[1] == kind && strings.EqualFold(name[0], v) {
					weights[name], found = max(0, w)+top, true
				}
			}
			if !found {
				weights[[2]string{v, kind}] = top
			}
		}
		for _, v := range p.Dislikes.IDs(kind) {
			for name, w := range weights {
				if name[1] == kind && strings.EqualFold(name[0], v) && w > 0 {
					weights[name] = w * taste.LessWeight
				}
			}
		}
	}
	liked, disliked = []trait{}, []trait{}
	for name, w := range weights {
		if limits[name[1]] == 0 {
			continue
		}
		if w > 0 {
			liked = append(liked, trait{Name: name[0], Kind: name[1], Score: w})
		} else if w < 0 {
			disliked = append(disliked, trait{Name: name[0], Kind: name[1], Score: -w})
		}
	}
	order := func(a, b trait) int {
		return cmp.Or(cmp.Compare(b.Score, a.Score), cmp.Compare(a.Name, b.Name), cmp.Compare(a.Kind, b.Kind))
	}
	slices.SortFunc(liked, order)
	slices.SortFunc(disliked, order)
	counts := map[string]int{}
	liked = slices.DeleteFunc(liked, func(t trait) bool {
		counts[t.Kind]++
		return counts[t.Kind] > limits[t.Kind]
	})
	return liked, disliked[:min(8, len(disliked))]
}

// owned reports whether the person already likes, dislikes or never wants a learnt trait, which
// then shows as theirs rather than as learnt.
func owned(p preferences.Preferences, t trait) bool {
	// Naming a shape they like answers which shapes they like.
	if t.Kind == "shapes" && len(p.Likes.IDs("shapes")) > 0 {
		return true
	}
	if t.Kind == "themes" || t.Kind == "words" || t.Kind == "tags" {
		key := taste.Key(t.Name)
		if key != "" && slices.ContainsFunc(slices.Concat(p.Likes.Refs, p.Dislikes.Refs), func(r taste.Ref) bool {
			return (r.Kind == "words" || r.Kind == "tags") && taste.Key(r.ID) == key
		}) {
			return true
		}
	}
	return taste.HasFold(p.Likes.IDs(t.Kind), t.Name) || taste.HasFold(p.Dislikes.IDs(t.Kind), t.Name) ||
		slices.ContainsFunc(p.Dislikes.Phrases(), func(e string) bool { return taste.Mentions(t.Name, e) })
}
