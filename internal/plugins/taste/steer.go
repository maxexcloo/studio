package taste

import (
	"cmp"
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/radiance"
)

// loraNames reads the adapters a request ran with: names, or objects with a name.
func loraNames(params []byte) []string {
	var request struct {
		LoRAs []json.RawMessage `json:"loras"`
		LoRA  json.RawMessage   `json:"lora"`
	}
	if json.Unmarshal(params, &request) != nil {
		return nil
	}
	var names []string
	for _, raw := range append(request.LoRAs, request.LoRA) {
		var name string
		if json.Unmarshal(raw, &name) != nil {
			var adapter struct{ Name string }
			_ = json.Unmarshal(raw, &adapter)
			name = adapter.Name
		}
		if name = strings.TrimSpace(name); name != "" && !slices.Contains(names, name) {
			names = append(names, name)
		}
	}
	return names
}

// shapeOf is a width-over-height ratio to two places.
func shapeOf(width, height float64) string {
	if !(width > 0 && height > 0) {
		return ""
	}
	return strconv.FormatFloat(math.Round(width/height*100)/100, 'f', -1, 64)
}

var shapes = [][2]float64{{1, 1}, {4, 5}, {3, 4}, {2, 3}, {9, 16}, {5, 4}, {4, 3}, {3, 2}, {16, 9}, {21, 9}}

// shapeName names a shape as people read it, such as "Portrait 2:3"; trained buckets round
// common shapes, such as 1344 × 768 for 16:9.
func shapeName(shape string) string {
	ratio, err := strconv.ParseFloat(shape, 64)
	if err != nil {
		return shape
	}
	orientation := "Square"
	if ratio > 1.02 {
		orientation = "Landscape"
	} else if ratio < 0.98 {
		orientation = "Portrait"
	}
	best, near := math.Inf(1), shape+":1"
	for _, s := range shapes {
		if d := math.Abs(s[0]/s[1] - ratio); d < 0.04 && d < best {
			best, near = d, strconv.FormatFloat(s[0], 'f', -1, 64)+":"+strconv.FormatFloat(s[1], 'f', -1, 64)
		}
	}
	return orientation + " " + near
}

// mentions reports whether text names phrase as whole words, ignoring case: "cat" matches
// "a black cat" but not "category".
func mentions(text, phrase string) bool {
	text, phrase = strings.ToLower(text), strings.ToLower(strings.TrimSpace(phrase))
	if phrase == "" {
		return false
	}
	word := func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }
	for from := 0; ; {
		i := strings.Index(text[from:], phrase)
		if i < 0 {
			return false
		}
		start, end := from+i, from+i+len(phrase)
		before, after := ' ', ' '
		for _, r := range text[:start] {
			before = r
		}
		for _, r := range text[end:] {
			after = r
			break
		}
		if !word(before) && !word(after) {
			return true
		}
		from = start + 1
	}
}

func (s sample) text() string {
	if s.prompt != "" {
		return s.prompt
	}
	return strings.TrimSpace(strings.Join([]string{s.title, s.tags}, " "))
}

// setTags reads the caption tags the gallery describer wrote.
func (s *sample) setTags(raw string) {
	if json.Unmarshal([]byte(raw), &s.tagList) == nil {
		s.tags = strings.Join(s.tagList, " ")
	}
}

// excluded reports whether a sample names a word or tag the person never wants, or used a model,
// LoRA or shape they never want.
func (s sample) excluded(p Preferences) bool {
	text := s.prompt + " " + s.title + " " + s.tags + " " + s.caption
	values := s.values()
	return slices.ContainsFunc(p.Dislikes.Refs, func(r Ref) bool {
		return r.Never && (r.Kind == "words" && mentions(text, r.ID) || hasFold(values[r.Kind], r.ID))
	})
}

// values lists what a sample had of each trait kind but words: its model, LoRAs, shape and tags.
func (s sample) values() map[string][]string {
	out := map[string][]string{"loras": s.loras, "tags": s.tagList}
	if s.model != "" {
		out["models"] = []string{s.model}
	}
	if s.shape != "" {
		out["shapes"] = []string{s.shape}
	}
	return out
}

// A disliked value keeps a quarter of what a liked value earned.
const lessWeight = 0.25

// steer applies the person's preferences to training samples: a subject they never want teaches
// no liking; a liked result with a liked model, LoRA, shape or tag counts at least as much as the
// best liked result plus one more; with a disliked one it keeps a quarter. Words and text steer
// only the text writers.
func steer(samples []sample, p Preferences) {
	top := 1.0
	for _, item := range samples {
		top = max(top, item.weight)
	}
	marked := func(item sample, s Side) bool {
		values := item.values()
		return slices.ContainsFunc(s.Refs, func(r Ref) bool { return hasFold(values[r.Kind], r.ID) })
	}
	for i := range samples {
		item := &samples[i]
		if item.weight <= 0 {
			continue
		}
		switch {
		case item.excluded(p):
			item.weight = 0
		case marked(*item, p.Likes):
			item.weight += top
		case marked(*item, p.Dislikes):
			item.weight *= lessWeight
		}
	}
}

// A trait is a learnt word, model, LoRA, shape or tag.
type trait struct {
	Name  string  `json:"name"`
	Kind  string  `json:"kind"`
	Score float64 `json:"score"`
}

var ignoredWords = " about after again background before could from have into just made make more only over same some than that their them then there these they this through under very what when where which while will with would "

// traits scores what the samples had, steered by the person's references: a liked model, LoRA,
// shape or tag scores at least as well as the best of its kind plus that again, and a disliked one keeps a
// quarter of what it earned. Liked lists each kind's best within its limit; disliked the eight
// that most lean away.
func traits(samples []sample, p Preferences) (liked, disliked []trait) {
	weights := map[[2]string]float64{}
	for _, item := range samples {
		names := map[[2]string]bool{}
		for kind, values := range item.values() {
			for _, v := range values {
				names[[2]string{v, kind}] = true
			}
		}
		for _, word := range strings.FieldsFunc(strings.ToLower(radiance.Truncate(item.prompt+" "+item.title+" "+item.tags, 1600)),
			func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsNumber(c) }) {
			if len(word) >= 4 && !strings.Contains(ignoredWords, " "+word+" ") {
				names[[2]string{word, "words"}] = true
			}
		}
		for name := range names {
			weights[name] += item.weight
		}
	}
	for _, kind := range []string{"loras", "models", "shapes", "tags"} {
		top := 1.0
		for name, w := range weights {
			if name[1] == kind {
				top = max(top, w)
			}
		}
		for _, v := range p.Likes.ids(kind) {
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
		for _, v := range p.Dislikes.ids(kind) {
			for name, w := range weights {
				if name[1] == kind && strings.EqualFold(name[0], v) && w > 0 {
					weights[name] = w * lessWeight
				}
			}
		}
	}
	liked, disliked = []trait{}, []trait{}
	for name, w := range weights {
		if w > 0 {
			liked = append(liked, trait{name[0], name[1], w})
		} else if w < 0 {
			disliked = append(disliked, trait{name[0], name[1], -w})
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
		return counts[t.Kind] > traitLimits[t.Kind]
	})
	return liked, disliked[:min(8, len(disliked))]
}

// owned reports whether the person already likes, dislikes or never wants a learnt trait, which
// then shows as theirs rather than as learnt.
func owned(p Preferences, t trait) bool {
	return hasFold(p.Likes.ids(t.Kind), t.Name) || hasFold(p.Dislikes.ids(t.Kind), t.Name) ||
		slices.ContainsFunc(p.Dislikes.phrases(), func(e string) bool { return mentions(t.Name, e) })
}
