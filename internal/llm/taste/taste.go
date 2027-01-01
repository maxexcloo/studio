// Package taste is what a writer is told of the person it writes for, and what Studio's parts share of their
// taste: the references they like and dislike, the steering a writer receives and how it is worded, and what
// models and LoRAs are known by. The Taste plugin fills it in; others read it through domains.Taste.
package taste

import (
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// A Ref is something the person likes or dislikes, named as learnt traits name it: kind is "words",
// "models" (an ID), "families" (a model family's key), "loras" (a name), "roles" (a LoRA role of
// the Library's), "shapes" (an orientation: square, landscape or portrait), "resolutions" (a
// gallery Size band's ID, such as "1k-1.5k"), "traits" (one of TraitPairs, such as "loras") or "tags".
// A disliked one marked never is a hard rule, applied everywhere: a word or tag is never included
// and anything else never used. A liked word or tag marked always is its opposite: every prompt
// Studio writes includes it.
type Ref struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Never  bool   `json:"never,omitempty"`
	Always bool   `json:"always,omitempty"`
}

// A Side is what the person likes or dislikes: their own words and the values they pick.
type Side struct {
	Text string `json:"text"`
	Refs []Ref  `json:"refs"`
}

func HasFold(list []string, v string) bool {
	return slices.ContainsFunc(list, func(o string) bool { return strings.EqualFold(o, v) })
}

// ids lists a side's references of one kind.
func (s Side) IDs(kind string) []string {
	var out []string
	for _, r := range s.Refs {
		if r.Kind == kind {
			out = append(out, r.ID)
		}
	}
	return out
}

// split separates the references marked always or never, a side's rules, from the rest.
func (s Side) Split() (rules, rest Side) {
	for _, r := range s.Refs {
		if r.Always || r.Never {
			rules.Refs = append(rules.Refs, r)
		} else {
			rest.Refs = append(rest.Refs, r)
		}
	}
	rest.Text = s.Text
	return rules, rest
}

// phrases lists the words and tags a side marks always or never.
func (s Side) Phrases() []string {
	var out []string
	for _, r := range s.Refs {
		if (r.Always || r.Never) && (r.Kind == "words" || r.Kind == "tags") {
			out = append(out, r.ID)
		}
	}
	return out
}

func (r Ref) Same(o Ref) bool { return r.Kind == o.Kind && strings.EqualFold(r.ID, o.ID) }

// parting is where a person's own words end one like and begin the next.
var parting = regexp.MustCompile(`[\n;]+|[.!?]+(?:\s+|$)`)

// Parts are the things a side's own words name: a line, a sentence or a place in a list each.
func (s Side) Parts() []string {
	var out []string
	for _, line := range parting.Split(s.Text, -1) {
		items := []string{line}
		if strings.Count(line, ",") > 1 {
			items = strings.Split(line, ",")
		}
		for _, item := range items {
			if item = strings.TrimPrefix(strings.TrimSpace(item), "and "); item != "" {
				out = append(out, item)
			}
		}
	}
	return out
}

// Steering is what an area's prompt writer receives of an account's taste: the likes marked always,
// the dislikes marked never whatever the area; the other likes and dislikes, those learnt among
// them, and what Studio learnt while the area is on.
type Steering struct {
	On       bool   `json:"on"`
	Likes    Side   `json:"likes"`
	Dislikes Side   `json:"dislikes"`
	Learnt   string `json:"learnt"`
	// Asks are what they keep asking for, most asked first, which writers see a draw of.
	Asks []string `json:"asks,omitempty"`
	// LearntWords are the words Studio learnt they like, most liked first, which writers see a draw of.
	LearntWords []string `json:"learntWords,omitempty"`
	// Themes are what the work they like has in common and Away what they turn down has, each strongest
	// first, in place of learnt words where Studio could group it by meaning.
	// Without a grouping, Away holds single words.
	Themes []Theme `json:"themes,omitempty"`
	Away   []Theme `json:"away,omitempty"`
	Always Side    `json:"always"`
	Never  Side    `json:"never"`
	// Shapes are the learnt scores of the orientations their liked results had.
	Shapes map[string]float64 `json:"shapes,omitempty"`
	// Explore is whether they ask for variety, in their likes or what they keep asking for.
	Explore bool `json:"explore,omitempty"`
}

// A Theme is what several things a person liked, or turned down, have in common: its short name, and
// the caption nearest its middle for comparing by meaning. Writers see only the name, as they copy
// what they are shown.
type Theme struct {
	Name    string `json:"name"`
	Example string `json:"example"`
}

// MostThemes is how many themes a side has at most, and drawnThemes how many of a side's a writer
// sees at a time at most: half as many as words, as each says what several words do.
const (
	MostThemes  = 12
	drawnThemes = 6
)

func themeNames(themes []Theme) string {
	var out []string
	for _, t := range themes[:min(drawnThemes, len(themes))] {
		out = append(out, t.Name)
	}
	return strings.Join(out, "; ")
}

// Phrases lists the words and tags never to include.
func (s Steering) Phrases() []string { return s.Never.Phrases() }

// Allowing is the steering without the Never and disliked words and tags that own names: what the
// person typed, or the prompt being changed, stands whatever their taste, which rules only what Studio writes.
func (s Steering) Allowing(own ...string) Steering {
	named := func(r Ref) bool {
		return (r.Kind == "words" || r.Kind == "tags") &&
			slices.ContainsFunc(own, func(text string) bool { return Names(h3.Descriptive(text), r.ID) })
	}
	s.Never.Refs = slices.DeleteFunc(slices.Clone(s.Never.Refs), named)
	s.Dislikes.Refs = slices.DeleteFunc(slices.Clone(s.Dislikes.Refs), named)
	return s
}

// Excluded reports whether a prompt names a word or tag the account's taste never includes, leaving
// out the labels of a model's format.
func Excluded(prompt string, never []string) bool {
	text := h3.Descriptive(prompt)
	return slices.ContainsFunc(never, func(e string) bool { return Names(text, e) })
}

// Unwanted is why a prompt Studio wrote must be written again, naming the words and tags of never
// it includes, or "".
func Unwanted(prompt string, never []string) string {
	prompt = h3.Descriptive(prompt)
	var named []string
	for _, phrase := range never {
		if Names(prompt, phrase) {
			named = append(named, `"`+phrase+`"`)
		}
	}
	if len(named) == 0 {
		return ""
	}
	return "Your prompt includes " + strings.Join(named, ", ") + ", which the person's taste says never to include; rewrite it leaving them out, never naming or negating them, and describe what is there instead."
}

// Without is the steering less the Always words and tags named, which a request goes against.
func (s Steering) Without(always []string) Steering {
	s.Always.Refs = slices.DeleteFunc(slices.Clone(s.Always.Refs), func(r Ref) bool { return HasFold(always, r.ID) })
	return s
}

// Complete is a prompt with each word or tag the account always includes that it doesn't name,
// added at the end of what it describes, before any sound or music section; an empty prompt stays empty.
func (s Steering) Complete(prompt string) string {
	if strings.TrimSpace(prompt) == "" {
		return prompt
	}
	described, after := h3.Described(prompt)
	for _, phrase := range s.lacking(described) {
		described = strings.TrimRight(described, " .,;\n") + ", " + phrase
	}
	return described + after
}

// Lacking is why a prompt Studio wrote should be written again, naming the words and tags the account
// always includes that it doesn't, or "". Complete adds those a second try still leaves out.
func (s Steering) Lacking(prompt string) string {
	described, _ := h3.Described(prompt)
	var named []string
	for _, phrase := range s.lacking(described) {
		named = append(named, `"`+phrase+`"`)
	}
	if len(named) == 0 {
		return ""
	}
	return "Your prompt leaves out " + strings.Join(named, ", ") + ", which the person's taste says always to include; rewrite it with those exact words worked into what it describes."
}

func (s Steering) lacking(described string) (out []string) {
	for _, phrase := range s.Always.Phrases() {
		if !Mentions(described, phrase) {
			out = append(out, phrase)
		}
	}
	return out
}

// Lean is how much to favour a model, family, LoRA, role, shape or resolution (kind as a Ref's): none for one marked never,
// double for a liked one and LessWeight for a disliked one while the area's taste is on, else 1.
func (s Steering) Lean(kind, id string) float64 {
	switch {
	case HasFold(s.Never.IDs(kind), id):
		return 0
	case HasFold(s.Likes.IDs(kind), id):
		return 2
	case HasFold(s.Dislikes.IDs(kind), id):
		return LessWeight
	}
	return 1
}

// TraitLean is how much to favour a trait of TraitPairs against its opposite: none for one marked
// never, above 1 for one liked or whose opposite is disliked, below 1 for the reverse, else 1.
func (s Steering) TraitLean(id string) float64 {
	lean, opposite := s.Lean("traits", id), s.Lean("traits", TraitPairs[id])
	if lean == 0 || opposite == 0 {
		return lean * 4
	}
	return lean / opposite
}

// shownLearnt is how many learnt words an undrawn steering shows.
const shownLearnt = 12

// Sampled is the steering with at most n of its liked words and tags, and of its learnt words, drawn at random, so writers
// rotate through everything they like rather than always leaning on the same few. Of what their own words name, and of the
// themes and requests Studio learnt, it has half, so none is in most calls. What they said they dislike is all there.
func (s Steering) Sampled(rng *rand.Rand, n int) Steering {
	rest, words := s.Apart()
	rest.Likes.Refs = append(rest.Likes.Refs, prompts.Sample(rng, words, n)...)
	if parts := rest.Likes.Parts(); len(parts) > 1 {
		rest.Likes.Text = strings.Join(prompts.Sample(rng, parts, min(n, half(parts))), "; ")
	}
	rest.LearntWords = prompts.Sample(rng, rest.LearntWords, n)
	rest.Asks = prompts.Sample(rng, rest.Asks, min(n, half(rest.Asks)))
	rest.Themes = prompts.Sample(rng, rest.Themes, min(n, drawnThemes, half(rest.Themes)))
	rest.Away = prompts.Sample(rng, rest.Away, min(n, drawnThemes, half(rest.Away)))
	return rest
}

func half[T any](list []T) int { return (len(list) + 1) / 2 }

// Limits is the steering without what they like and what Studio learnt, for a direct edit, fix or
// recreation alone: the change and the prompt say what to show, and a writer copies what it is shown,
// even over the prompt's own subject. A writer with something left to choose sees what they like.
func (s Steering) Limits() Steering {
	s.Likes, s.Learnt, s.Asks, s.LearntWords, s.Themes, s.Away = Side{}, "", nil, nil, nil, nil
	return s
}

// Apart is the steering without its liked words and tags, and those.
func (s Steering) Apart() (rest Steering, words []Ref) {
	var others []Ref
	for _, r := range s.Likes.Refs {
		if r.Kind == "words" || r.Kind == "tags" {
			words = append(words, r)
		} else {
			others = append(others, r)
		}
	}
	s.Likes.Refs = others
	return s, words
}

// LikesLead has a writer with something left to choose lean on what the person likes, never at the
// cost of the picture's own subject.
const LikesLead = "Let the person's taste steer how what changes looks, never who or what the picture shows."

// Lines labels the steering for a text model, Always and Never last.
func (s Steering) Lines() []string {
	var lines []string
	add := func(label string, values ...string) {
		if text := strings.Join(slices.DeleteFunc(values, func(v string) bool { return v == "" }), ", "); text != "" {
			lines = append(lines, label+text)
		}
	}
	shapes := func(side Side) []string {
		var out []string
		for _, shape := range side.IDs("shapes") {
			out = append(out, orientationNames[shape])
		}
		return out
	}
	traits := func(side Side) []string {
		var out []string
		for _, id := range side.IDs("traits") {
			out = append(out, traitNames[id])
		}
		return out
	}
	resolutions := func(side Side) []string {
		var out []string
		for _, id := range side.IDs("resolutions") {
			out = append(out, ResolutionName(id))
		}
		return out
	}
	add("What they like: ", s.Likes.Text)
	add("More of: ", append(s.Likes.IDs("words"), s.Likes.IDs("tags")...)...)
	add("Favorite models: ", s.Likes.IDs("models")...)
	add("Favorite model families: ", s.Likes.IDs("families")...)
	add("Favorite LoRAs: ", s.Likes.IDs("loras")...)
	add("Favorite LoRA roles: ", s.Likes.IDs("roles")...)
	add("Favorite shapes: ", shapes(s.Likes)...)
	add("Favorite resolutions: ", resolutions(s.Likes)...)
	add("What they dislike: ", s.Dislikes.Text)
	add("Less of: ", append(s.Dislikes.IDs("words"), s.Dislikes.IDs("tags")...)...)
	add("Use these models less: ", s.Dislikes.IDs("models")...)
	add("Use these model families less: ", s.Dislikes.IDs("families")...)
	add("Use these LoRAs less: ", s.Dislikes.IDs("loras")...)
	add("Use these LoRA roles less: ", s.Dislikes.IDs("roles")...)
	add("Use these shapes less: ", shapes(s.Dislikes)...)
	add("Use these resolutions less: ", resolutions(s.Dislikes)...)
	add("Prefer results: ", traits(s.Likes)...)
	add("Prefer fewer results: ", traits(s.Dislikes)...)
	learnt := s.Learnt
	if len(s.Asks) > 0 {
		learnt = strings.TrimSpace("Often asks for " + strings.Join(s.Asks, ", ") + ". " + learnt)
	}
	if away := themeNames(s.Away); away != "" {
		learnt = strings.TrimSpace("Leans away from " + away + ". " + learnt)
	}
	if themes := themeNames(s.Themes); themes != "" {
		learnt = strings.TrimSpace("Likes " + themes + ". " + learnt)
	}
	if words := s.LearntWords[:min(shownLearnt, len(s.LearntWords))]; len(words) > 0 {
		learnt = strings.TrimSpace("Likes " + strings.Join(words, ", ") + ". " + learnt)
	}
	add("Their taste, as Studio learned it: ", learnt)
	add(AlwaysLead, s.Always.Phrases()...)
	add(NeverLead, s.Phrases()...)
	add("Never use these models: ", s.Never.IDs("models")...)
	add("Never use these model families: ", s.Never.IDs("families")...)
	add("Never use these LoRAs: ", s.Never.IDs("loras")...)
	add("Never use these LoRA roles: ", s.Never.IDs("roles")...)
	add("Never use these shapes: ", shapes(s.Never)...)
	add("Never use these resolutions: ", resolutions(s.Never)...)
	add("Never make results: ", traits(s.Never)...)
	return lines
}

// Facts are what Radiance's cards and the Library say of models and LoRAs, for references that
// name them broadly: a model's family ("families") and whether it is uncensored and fast
// ("traits"), and a LoRA's role ("roles").
type Facts struct {
	// Families is each model's family key, as its card names it.
	Families map[string]string
	// ModelTraits are each model's own traits of TraitPairs: uncensored or censored, and fast or
	// slow for one whose card gives a speed.
	ModelTraits map[string][]string
	// Role is a LoRA's role (a loras.Role), nil while none is known.
	Role func(lora string) string
	// Listed reports whether the cloud gateway lists a model, nil without one.
	Listed func(model string) bool
}

// Cloud reports whether a cloud generation model made what model made.
func (f Facts) Cloud(model string) bool {
	return modelnames.HostedFamily(model) != "" || f.Listed != nil && f.Listed(model)
}

// Family is a model's family: its card's, or the one its guide is filed under for a cloud model.
func (f Facts) Family(model string) string {
	if f.Cloud(model) {
		return modelnames.CloudFamilyOf(model)
	}
	return f.Families[model]
}

// traits are a model's own traits: its card's, or censored for a cloud generation model, which
// its provider moderates.
func (f Facts) Traits(model string) []string {
	if f.Cloud(model) {
		return []string{"censored"}
	}
	return f.ModelTraits[model]
}

// resultTraits are the broad traits of a result made on model with loras: whether it loaded
// LoRAs, whether a cloud generation model made it, then the model's own.
func (f Facts) ResultTraits(model string, loras []string) []string {
	out := []string{"no-loras", "local"}
	if len(loras) > 0 {
		out[0] = "loras"
	}
	if f.Cloud(model) {
		out[1] = "cloud"
	}
	return append(out, f.Traits(model)...)
}

// roles are the roles of a result's LoRAs.
func (f Facts) Roles(loras []string) []string {
	var out []string
	for _, name := range loras {
		out = append(out, f.role(name))
	}
	return out
}

// role is a LoRA's role, "" while none is known.
func (f Facts) role(name string) string {
	if f.Role == nil {
		return ""
	}
	return f.Role(name)
}

// ModelLean is how much to favour a model: its own Lean times its family's and each of its traits'.
func (s Steering) ModelLean(f Facts, model string) float64 {
	lean := s.Lean("models", model) * s.Lean("families", f.Family(model))
	for _, t := range f.Traits(model) {
		lean *= s.TraitLean(t)
	}
	return lean
}

// LoRALean is how much to favour a LoRA: its own Lean times its role's.
func (s Steering) LoRALean(f Facts, name string) float64 {
	return s.Lean("loras", name) * s.Lean("roles", f.role(name))
}

// Liked is one of an account's best-liked prompts, with its best result: its media ID, caption and
// tags.
type Liked struct {
	ID              int64
	Prompt, Caption string
	Tags            []string
}

// Browsed is something the person saved while browsing a site (Civitai or Reddit): what its
// prompt describes, and when.
type Browsed struct {
	Site    string
	Phrases []string
	At      int64
}

// A Note is something the person told Chat about their taste, which Dream's writer reads.
type Note struct {
	ID        int64  `json:"id"`
	Text      string `json:"text"`
	CreatedAt int64  `json:"createdAt"`
}

func IsWord(t string) bool {
	return strings.IndexFunc(t, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }) == 0
}

// stems are text's words in lower case with a plural's s dropped, so "hats" and "hat" match.
func stems(text string) []string {
	return stemmed(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }))
}

func stemmed(words []string) []string {
	for i, w := range words {
		if len(w) > 3 && strings.HasSuffix(w, "s") && !strings.HasSuffix(w, "ss") {
			words[i] = w[:len(w)-1]
		}
	}
	return words
}

func Key(phrase string) string { return strings.Join(stems(phrase), " ") }

// part splits text into words, as stems does, and the punctuation between them.
var part = regexp.MustCompile(`[\p{L}\p{N}]+|[,.!?;:()"\n]`)

var negations = map[string]bool{"no": true, "not": true, "without": true, "never": true, "avoid": true, "avoiding": true, "zero": true, "nor": true}

// Mentions reports whether text names phrase as whole words, ignoring case, plurals and mentions
// that say to leave it out: "cat" matches "two black cats" but not "category", "no cats" or "cat-free".
func Mentions(text, phrase string) bool {
	return found(text, phrase, false)
}

// Names is Mentions for a prompt a model draws from, where "denim-free" names denim too: the model
// draws the word it reads.
func Names(text, phrase string) bool {
	return found(text, phrase, true)
}

// found looks for phrase in text as Mentions does, counting one followed by "free" with free.
func found(text, phrase string, free bool) bool {
	want := stems(phrase)
	if len(want) == 0 {
		return false
	}
	have := stemmed(part.FindAllString(strings.ToLower(text), -1))
	for i := 0; i+len(want) <= len(have); i++ {
		if slices.Equal(have[i:i+len(want)], want) && !negated(have[:i]) && (free || !trailingFree(have[i+len(want):])) {
			return true
		}
	}
	return false
}

// trailingFree reports whether the phrase is immediately followed by "free" (as in "laundry-free"
// or "denim-free", which part splits into ["laundry", "free"]).
func trailingFree(after []string) bool {
	return len(after) > 0 && after[0] == "free"
}

// negated reports whether the few words before a mention, within its clause, leave it out, as in
// "without shiny buttons", "free of denim" or "free from laundry" but not "no hats, buttons" or
// "no hats with buttons".
func negated(before []string) bool {
	for i := len(before) - 1; i >= max(0, len(before)-3); i-- {
		w := before[i]
		if negations[w] || (w == "of" || w == "from") && i > 0 && before[i-1] == "free" {
			return true
		}
		if !IsWord(w) || w == "and" || w == "but" || w == "with" {
			return false
		}
	}
	return false
}

// A disliked value keeps a quarter of what a liked value earned.
const LessWeight = 0.25

// Orientations are the shapes Likes and Dislikes name, as their stored IDs.
var Orientations = []string{"square", "landscape", "portrait"}

// Orientation is a size's shape: square within 0.9–1.1 width over height, else landscape or
// portrait, and "" for a size unknown.
func Orientation(width, height float64) string {
	if !(width > 0 && height > 0) {
		return ""
	}
	switch ratio := width / height; {
	case ratio > 1.1:
		return "landscape"
	case ratio < 0.9:
		return "portrait"
	}
	return "square"
}

// orientationNames name each orientation as people read it.
var orientationNames = map[string]string{"square": "Square", "landscape": "Landscape", "portrait": "Portrait"}

// Resolution is the ID of the gallery's Size band holding a size's long edge, so a resolution
// Likes and Dislikes name holds what the gallery's Size filter lists under it; "" for a size unknown.
func Resolution(width, height float64) string {
	if !(width > 0 && height > 0) {
		return ""
	}
	edge := int(max(width, height))
	for _, band := range listing.GallerySizes {
		if edge <= band.Max {
			return band.ID
		}
	}
	return ""
}

// ResolutionName is a band's name as the gallery's Size filter reads, "" for an ID that is none.
func ResolutionName(id string) string {
	for _, band := range listing.GallerySizes {
		if band.ID == id {
			return band.Label
		}
	}
	return ""
}

// TraitPairs are the broad traits Likes and Dislikes name, by stored ID, each with its opposite:
// whether a result loaded LoRAs, whether it was made on a cloud model, and whether its model is
// one marked uncensored and a fast one.
var TraitPairs = map[string]string{"loras": "no-loras", "no-loras": "loras", "cloud": "local", "local": "cloud",
	"uncensored": "censored", "censored": "uncensored", "fast": "slow", "slow": "fast"}

var traitNames = map[string]string{"loras": "With LoRAs", "no-loras": "Without LoRAs", "cloud": "Cloud", "local": "Local",
	"uncensored": "From uncensored models", "censored": "From censored models", "fast": "From fast models", "slow": "From quality models"}
