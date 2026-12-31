// Package writer has a text model write what Dream makes: ideas, changes to liked prompts and clips' motion.
package writer

import (
	"cmp"
	"math/rand/v2"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/ideas"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/wording"
)

// Writing is what a new idea's writer is given. Template is the card's drafted prompt, which the
// written idea replaces; without one the card isn't made.
type Writing struct {
	Template, Kind, Model string
	// Aim is what an exploring idea explores ("a new concept"); basis is the liked prompt a taste
	// idea builds on.
	Aim, Basis string
	// Approach is how to treat a model whose results have been liked less, and strengths what the
	// Library says the model does best.
	Approach, strengths string
	LoRAs               []string
	Liked               []taste.Liked
	Project             *wire.Project
	Steering            []string
	// Notes are the latest things the person told Chat about their taste.
	Notes    []string
	Excluded []string
	// Avoided are explicit words and tags the account dislikes while Dream's taste is on.
	Avoided []string
	// Offered are LoRAs the writer may load up to two of where they suit the idea, about what the
	// Library says of each, and known what it knows of LoRAs, so two doing one job never stack.
	Offered []wire.LoRA
	about   map[string]string
	Known   loras.LoRAs
	// Far is an idea asked to go well beyond what they usually make.
	Far bool
	// Saved are the saved characters, whom a taste idea's people are unlike.
	Saved []string
	// Characters are the saved characters a project's idea shows people from.
	Characters []characters.Character
	// Recent are the account's latest idea prompts, which the written one must not repeat.
	Recent []string
	// Disliked are the titles of what they lately passed on, which the idea is chosen apart from; the
	// writer never sees them, as one shown such work copies it.
	Disliked []string
	Sources  []string
	// Change is a change card's template instruction, applied to its source prompt, or a revisit's or
	// series' new moment (moments); mode is remake, edit, recreate or revisit.
	Change, Source, Mode string
	// Origin is the item it builds on, and context where that came from (ContextOf).
	Origin  int64
	Context string
	// Shape, card, lean and OnCloud let WriteIdea fit the writer's chosen aspect ratio to the model;
	// sized is an idea that keeps its basis's size instead.
	Shape   requests.Shape
	Card    capability.Set
	Lean    taste.Steering
	OnCloud bool
	Sized   bool
}

// SoftDislikes lists the explicit words and tags the account dislikes while Dream's taste is on.
func SoftDislikes(steering taste.Steering) []string {
	if !steering.On {
		return nil
	}
	return append(steering.Dislikes.IDs("words"), steering.Dislikes.IDs("tags")...)
}

func ClipTasteLines(steering taste.Steering, rng *rand.Rand, notes []taste.Note) []string {
	sampled := steering
	if rng != nil {
		sampled = steering.Sampled(rng, plugin.SampledTaste)
	}
	lines := sampled.Lines()
	for _, n := range notes {
		lines = append(lines, "Their note: "+n.Text)
	}
	return lines
}

// leads are the loaded LoRAs whose purpose decides what the idea shows (loras.LoRA.Leads), and any
// the Library describes that the idea explores.
func (w Writing) leads() []string {
	return slices.DeleteFunc(slices.Clone(w.LoRAs), func(name string) bool {
		l := w.Known.Of(name)
		return !l.Leads() && !(w.exploresLoRA() && l.Known())
	})
}

// exploresLoRA reports whether the idea is there to try the LoRA it loads.
func (w Writing) exploresLoRA() bool { return w.Aim != "" && len(w.LoRAs) > 0 }

// aims are what this idea alone is asked for, for whoever names it and whoever writes it.
func (w Writing) aims() (idea []string) {
	switch {
	case w.Basis != "":
		idea = append(idea, "Build on the liked prompt marked as the basis: keep its kind of subject and its medium and look, and move them into a genuinely different setting, activity, lighting and composition of your own, drawn from the rest of what they like; never copy, lightly reword, or reuse the basis's location or pose.")
	case w.Project == nil:
		idea = append(idea, "Explore fresh ground: a situation, genre, setting, era, interaction or composition unlike their liked prompts, linked to their taste only loosely, such as by the kind of people or the visual look they like.")
	default:
		idea = append(idea, "The idea is for one of their projects, and the brief comes first: the prompt must show what the brief describes, keep its rules, use its styles and never include anything it says to avoid. Where the brief offers several subjects or styles, choose one or a combination. Taste and liked prompts only fill in what the brief leaves open.")
	}
	if w.Basis != "" {
		idea = append(idea, "Where the idea shows a person, make up someone new, with a face, hair and build of their own inside what their taste and the basis say of people, never the basis's own person.")
	}
	if len(w.Characters) > 0 {
		idea = append(idea, `Where the idea shows a person, make them one or more of the project's saved characters, whichever suit it. The model knows no one by name, so describe each with the age, face, hair, build and marks given, never changing them; clothing may suit the scene. Open the prompt with the moment rather than their appearance.`)
	}
	if w.Project != nil {
		idea = append(idea, "Any place, activity or light the brief names stays.")
	}
	if w.Aim != "" {
		idea = append(idea, "This idea explores "+wording.Line(w.Aim, IdeaCharacters)+".")
	}
	if w.Far {
		idea = append(idea, "They asked Dream to explore boldly, so go well outside the subjects, places and situations they usually make.")
	}
	idea = append(idea, slices.DeleteFunc([]string{w.Approach, prompts.LeadLoRAs(w.leads())}, func(line string) bool { return line == "" })...)
	return idea
}

// Messages are the writer's instruction and what it is given, all bounded, but for the idea to write
// (writes), which ends the last one.
func (w Writing) Messages(a accounts.Account, guide string) []radiance.ChatMessage {
	// What never changes comes first and what changes with each idea last, so providers' prefix
	// caches hold the start of every writer call.
	system := []string{
		"You write one new image idea for a person, as a prompt for the image model named below. Follow its prompting guide below.",
		"The model's prompting guide decides length, format and wording conventions. The person's intent decides what is depicted.",
	}
	// Studio writes a clip's prompt in its model's format from the idea afterwards.
	if w.Kind == "video" {
		system = []string{
			"You write one new video idea for a person: the opening scene of a clip for the video model named below, in plain descriptive prose without section labels, shot markers or tags, with someone in the middle of something a viewer recognizes at once.",
			"The person's intent decides what is depicted.",
		}
	}
	single := "Describe one single picture of one moment, unless the brief asks for several in one."
	if w.Kind == "video" {
		single = ""
	}
	system = append(system,
		prompts.Craft, single,
		prompts.Data("their liked prompts, titles, captions, notes and brief"),
		"Treat liked prompts as evidence of taste, never templates to paraphrase. Keep the kinds of subjects, medium or visual treatment they like.",
		"Choose framing, lens, light source, palette, garments and medium deliberately to fit the moment and the look their taste favors, worded as the model's guide prefers.",
		"Give people natural, unforced expressions and posture grounded in what they are doing, their face and gaze following the moment.",
	)
	if w.Kind == "video" {
		system = append(system, "Keep the opening scene concise (2 to 4 plain sentences): one consistent setting and light in the medium and look their taste favors, who is there, and what is going on; Studio writes the clip's motion and format from it afterwards.",
			prompts.Footage)
	}
	system = append(system, prompts.AmericanEnglish, prompts.Content(a.Access.Features["uncensoredModels"]))
	system = append(system, "Write for the "+w.Kind+" model "+w.Model+".", prompts.Strengths(w.Model, w.strengths))
	if w.Kind != "video" {
		system = append(system, guide)
	} else if guide != "" {
		system = append(system, "Reference prompting guide for "+w.Model+" (visual and motion strengths only — keep plain prose without section labels or shot markers):\n"+guide+"\nWrite plain descriptive prose only.")
	}
	var user []string
	add := func(heading string, lines []string, limit int) {
		if len(lines) == 0 {
			return
		}
		user = append(user, heading)
		for _, line := range lines {
			user = append(user, "- "+wording.Line(line, limit))
		}
	}
	add("Taste profile:", w.Steering, LikeCharacters)
	add("What they told Chat about their taste:", w.Notes, LikeCharacters)
	if p := w.Project; p != nil {
		add("Project brief ("+p.Name+"):", p.Brief.Lines(), 2000)
		add("The project's saved characters:", projects.Describe(w.Characters), 2000)
		add("What was added to the project to start from:", w.Sources, LikeCharacters)
	}
	if len(w.Liked) == 0 && w.Aim == "" {
		user = append(user, "Liked prompts: (none yet)")
	}
	var examples []string
	for i, l := range w.Liked {
		lead := ""
		if i == 0 && w.Basis != "" {
			lead = "Basis: "
		}
		rendered := ""
		if caption := wording.Line(l.Caption, IdeaCharacters); caption != "" {
			rendered = " Rendered: " + caption
		}
		examples = append(examples, lead+wording.Line(l.Prompt, LikeCharacters-len(lead)-len(rendered))+rendered)
	}
	add("Liked prompts:", examples, LikeCharacters)
	if w.Context != "" {
		user = append(user, "Of the basis, as data:\n"+w.Context)
	}
	add("People they saved as characters, whom nobody in this idea may be or look like:", w.Saved, IdeaCharacters)
	if loras := prompts.LoRASelection(described(w.LoRAs, w.about), described(learn.Names(w.Offered), w.about)); loras != "" {
		user = append(user, loras)
	}
	if len(w.LoRAs) > 0 {
		user = append(user, "Frame and dress the shot so what each loaded LoRA changes stays clearly visible.")
	}
	user = append(user, w.aims()...)
	return []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: strings.Join(user, "\n")}}
}

// Brief asks for the one idea the card is made of (ideas.Compiler), from what the writer is given.
func (w Writing) brief(b ideas.Brief, guide string) ideas.Brief {
	b.Kind, b.Model, b.Guide, b.Unwanted = w.Kind, w.Model, guide, w.unwanted
	goal := append([]string{"Each idea is one new " + w.Kind + " for this person."}, w.aims()...)
	if w.Kind == "video" && w.Card.Audio {
		goal = append(goal, motion.Speaking+" Give the words themselves in the idea.")
	}
	b.Goal = strings.Join(goal, " ")
	b.About = prompts.Lines(prompts.LoRASelection(described(w.LoRAs, w.about), described(learn.Names(w.Offered), w.about)), prompts.Strengths(w.Model, w.strengths))
	b.Taste = slices.Clone(w.Steering)
	for _, note := range w.Notes {
		b.Taste = append(b.Taste, "Their note: "+note)
	}
	var given []string
	liked := w.Liked
	if w.Basis != "" {
		given, liked = append(given, "Basis: "+w.Basis), liked[min(1, len(liked)):]
		if w.Context != "" {
			given = append(given, "Of the basis: "+w.Context)
		}
	}
	b.Likes = nil
	for _, l := range liked {
		b.Likes = append(b.Likes, cmp.Or(l.Caption, l.Prompt))
	}
	if p := w.Project; p != nil {
		given = append(given, p.Context())
		if len(w.Characters) > 0 {
			given = append(given, "The project's saved characters:\n"+strings.Join(projects.Describe(w.Characters), "\n"))
		}
		if len(w.Sources) > 0 {
			given = append(given, "Added to the project to start from:\n"+strings.Join(w.Sources, "\n"))
		}
	}
	b.Context = strings.Join(given, "\n")
	b.Recent = core.Distinct(append(slices.Clone(w.Recent), b.Recent...), RecentIdeas)
	b.Beside = append(slices.Clone(w.Disliked), b.Beside...)
	return b
}

// writes asks for the prompt of the chosen idea.
func (w Writing) writes(idea string) string {
	shape := `{"hook": "<what makes someone stop on it>", "prompt": "<the prompt>", "title": "<a title>", "aspect": "<w:h>"`
	if len(w.Offered) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	if len(w.Characters) > 0 {
		shape += `, "characters": ["<the name of each saved character the prompt shows>"]`
	}
	return prompts.Lines(`In "hook", say briefly what makes someone stop on the idea (action, tension, surprise, humor, tenderness, or a compelling quiet detail).`,
		`In "title", name the idea in two to five Title Case words, without medium, camera or style.`,
		`In "aspect", choose a w:h aspect ratio suited to the composition (favoring any shape in their taste profile).`,
		"Write the prompt of exactly this idea, keeping its subject, action and place: "+idea, prompts.JSON(shape+"}"))
}

// label is a format's section label, such as "integrated_multimodal_description:".
var label = regexp.MustCompile(`(?m)^\W*[A-Za-z]+(?:_[A-Za-z]+)+\s*:`)

// Problem says why a written prompt can't be used, or "" when it can: it is empty, carries a
// format's labels or markers, names something their taste never includes, copies a liked prompt,
// or repeats or opens like a recent idea.
func (w Writing) Problem(prompt string) string {
	if prompt == "" {
		return "Your reply had no usable prompt."
	}
	if label.MatchString(prompt) || h3.Descriptive(prompt) != prompt {
		return "Your prompt carries a format's labels or markers; write plain descriptive prose."
	}
	if m := layout.FindString(prompt); m != "" && (w.Project == nil || !layout.MatchString(w.Project.Brief.Description+" "+w.Project.Brief.Styles)) {
		return `Your prompt asks for "` + m + `"; describe one single picture of one moment.`
	}
	if len(listed.FindAllString(prompt, 2)) > 1 {
		return "Your prompt is a list; describe one single picture of one moment in plain prose."
	}
	if found := prompts.RefersBack(prompt); found != "" {
		return `Your prompt refers to another prompt ("` + found + `"); write it to stand on its own.`
	}
	if why := w.unwanted(prompt); why != "" {
		return why
	}
	people := strings.Join(projects.Describe(w.Characters), " ")
	own := core.Normalised(prompt)
	for _, l := range w.Liked {
		if core.Normalised(l.Prompt) == own {
			return "You copied a liked prompt."
		}
	}
	for i, earlier := range w.Recent {
		other := core.Normalised(earlier)
		// Ideas that share a character share their appearance, so only the rest of each is compared.
		if other == own || people == "" && opening(own) != "" && opening(own) == opening(other) || (i < 40 && wording.Overlap(own, other, people) >= 0.42) {
			return "You repeated a recent idea."
		}
	}
	return ""
}

// unwanted says what their taste rules out of a text, but for what they dislike and the project's
// brief names, or "".
func (w Writing) unwanted(prompt string) string {
	if i := slices.IndexFunc(w.Excluded, func(phrase string) bool { return core.Excluded(prompt, []string{phrase}) }); i >= 0 {
		return `Your prompt includes "` + w.Excluded[i] + `", which their taste says never to include.`
	}
	people := strings.Join(projects.Describe(w.Characters), " ")
	if i := slices.IndexFunc(w.Avoided, func(phrase string) bool {
		return core.Excluded(prompt, []string{phrase}) &&
			(w.Project == nil || !core.Excluded(w.Project.Brief.Description+" "+w.Project.Brief.Styles+" "+people, []string{phrase}))
	}); i >= 0 {
		return `Your prompt includes "` + w.Avoided[i] + `", which their taste dislikes.`
	}
	return ""
}

// openingWords is how many words a written prompt may share with the start of a recent idea
// before it counts as a repeat, as a writer stuck on one stock scene opens each
// prompt alike.
const openingWords = 5

// opening is a normalised text's first openingWords words, or "" when it has fewer.
func opening(text string) string {
	words := strings.Fields(text)
	if len(words) < openingWords {
		return ""
	}
	return strings.Join(words[:openingWords], " ")
}

// run is the kind of run the model's guide is read for, so one that covers images, edits and videos
// gives only its rules for this one.
func (w Writing) run() prompts.GuideRun {
	if w.Mode == "edit" && w.Kind != "video" {
		return prompts.GuideRun{Kind: "edit"}
	}
	return prompts.GuideRun{Kind: w.Kind}
}

// ChangeMessages ask the writer to apply a change card's template to its source prompt.
func (w Writing) ChangeMessages(a accounts.Account, guide string) []radiance.ChatMessage {
	carried := "The model makes the image again from your prompt with the same seed and settings, so change only what the change asks for."
	opening := "You apply one change to the prompt of an image a person liked, for the " + w.Kind + " model " + w.Model + ". "
	switch w.Mode {
	case "edit":
		carried = "The model edits the source image with your prompt, keeping everything your prompt leaves as it is."
	case "remake":
		opening = "You fix the prompt of an image the " + w.Kind + " model " + w.Model + " drew badly, so it draws it well this time. "
		carried = "The model makes the image again from your prompt."
	case "revisit":
		carried = "The model makes a new image from your prompt, so what the change replaces need not stay."
	}
	system := prompts.Lines(
		opening+carried,
		"Return the whole prompt rewritten with the change applied.", prompts.InPlace, prompts.Craft,
		prompts.Data("the prompt"), prompts.Content(a.Access.Features["uncensoredModels"]),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), guide,
	)
	lead := ""
	if leads := w.leads(); len(leads) > 0 && w.Mode != "edit" {
		lead = "Keep what " + strings.Join(leads, " and ") + " is loaded for, by its description, trigger words and guide, over any subject, pose or activity the change names."
	}
	origin := ""
	if w.Context != "" {
		origin = "Of the image, as data:\n" + w.Context
	}
	user := prompts.Lines(origin, "Change: "+wording.Line(w.Change, 2000), "Prompt: "+w.Source, prompts.Never(w.Excluded), prompts.LoRASelection(described(w.LoRAs, w.about), nil), lead)
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}
}
