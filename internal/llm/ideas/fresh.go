package ideas

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/target"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// RecentIdeas is how many of the account's latest ideas a new one is kept apart from.
const RecentIdeas = 100

// The most of a line a new idea's writer is shown: of a liked prompt, and of anything shorter.
const (
	likeCharacters = 600
	lineCharacters = 320
)

// Fresh is one new idea nobody asked for in words, as Dream's are: what whoever names it (Brief) and whoever
// writes its prompt (Compiler.Fresh) are given.
type Fresh struct {
	// Kind is image or video, and Model the one it is for, with its prompting guide and what the Library says it
	// does best.
	Kind, Model, Guide, Strengths string
	Explicit                      bool
	// Aim is what an exploring idea explores ("a new concept"), and Basis the liked prompt an idea builds on, the
	// first of Liked.
	Aim, Basis string
	// Approach is how to treat a model whose results have been liked less.
	Approach string
	// LoRAs are those loaded and Offered those the writer may load up to two of, each with what the Library says
	// of it, and Leads the loaded ones whose purpose decides what the idea shows.
	LoRAs, Offered, Leads []string
	Liked                 []taste.Liked
	Project               *Project
	Steering              []string
	// Notes are the latest things the person told Chat about their taste.
	Notes []string
	// Excluded are what their taste never includes, and Avoided the explicit words and tags it dislikes.
	Excluded, Avoided []string
	// Far is an idea asked to go well beyond what they usually make.
	Far bool
	// Saved are the saved characters, whom a taste idea's people are unlike.
	Saved []string
	// Characters are the saved characters a project's idea shows people from, each by name and appearance.
	Characters []string
	// Recent are the account's latest idea prompts, which the written one must not repeat.
	Recent []string
	// Disliked are the titles of what they lately passed on, which the idea is chosen apart from; the
	// writer never sees them, as one shown such work copies it.
	Disliked []string
	// Sources are what was added to the project to start from, and Context where the basis came from.
	Sources []string
	Context string
}

// Project is a project an idea is for.
type Project struct {
	// Lines are its brief's, and Context those as whoever names the idea reads them.
	Name    string
	Lines   []string
	Context string
	// Shows is what the brief asks for in pictures, which may ask for what an idea is otherwise kept from.
	Shows string
}

// FreshPrompt is a new idea's prompt, with what its writer chose for it.
type FreshPrompt struct {
	Prompt string
	Title  string
	Aspect string
	LoRAs  []string
	// Characters are the names of the saved characters it shows.
	Characters []string
	// By is the text model that wrote it.
	By string `json:"-"`
}

// aims are what this idea alone is asked for, for whoever names it and whoever writes it.
func (f Fresh) aims() (idea []string) {
	switch {
	case f.Basis != "":
		idea = append(idea, "Build on the liked prompt marked as the basis: keep its kind of subject and its look, and take them somewhere genuinely different, drawn from the rest of what they like, with none of its wording, place or pose.")
	case f.Project == nil:
		idea = append(idea, "Explore fresh ground, unlike their liked prompts and linked to their taste only loosely.")
	default:
		idea = append(idea, "The idea is for one of their projects, and its brief comes first: show what it describes, by its rules and in its styles, with nothing it says to avoid, choosing where it offers several. Taste and liked prompts only fill in what it leaves open.")
	}
	if f.Basis != "" {
		idea = append(idea, "Anyone shown is someone new, inside what their taste and the basis say of people, never the basis's own person.")
	}
	if len(f.Characters) > 0 {
		idea = append(idea, `Where the idea shows a person, make them one or more of the project's saved characters. The model knows no one by name, so describe each as given, changing only what they wear. Open the prompt with the moment rather than their appearance.`)
	}
	if f.Aim != "" {
		idea = append(idea, "This idea explores "+wording.Line(f.Aim, lineCharacters)+".")
	}
	if f.Far {
		idea = append(idea, "They asked Dream to explore boldly, so go well outside what they usually make.")
	}
	idea = append(idea, slices.DeleteFunc([]string{f.Approach, target.LeadLoRAs(f.Leads)}, func(line string) bool { return line == "" })...)
	return idea
}

// Messages are the writer's instruction and what it is given, all bounded, for the prompt of the idea chosen.
func (f Fresh) Messages(idea string) []radiance.ChatMessage {
	// What never changes comes first and what changes with each idea last, so providers' prefix
	// caches hold the start of every writer call.
	system := []string{
		"You write one new image idea for a person, as a prompt for the image model named below. Its prompting guide decides the prompt's length and form, and the person's intent what it shows.",
	}
	// Studio writes a clip's prompt in its model's format from the idea afterwards.
	if f.Kind == "video" {
		system = []string{
			"You write one new video idea for a person: the opening scene of a clip for the video model named below, in 2 to 4 sentences of plain prose, with something going on that a viewer recognizes at once, in the medium and look their taste favors. Studio writes the clip's motion and format from it afterwards.",
		}
	}
	single := "Describe one single picture of one moment, unless the brief asks for several in one."
	if f.Kind == "video" {
		single = ""
	}
	system = append(system,
		prompts.Craft, single,
		prompts.Data("their liked prompts, titles, captions, notes and brief"),
		"A liked prompt is evidence of taste, never a template to paraphrase.",
	)
	if f.Kind == "video" {
		system = append(system, prompts.Footage)
	}
	system = append(system, prompts.AmericanEnglish, prompts.Content(f.Explicit))
	system = append(system, "Write for the "+f.Kind+" model "+f.Model+".", target.Strengths(f.Model, f.Strengths))
	if f.Kind != "video" {
		system = append(system, f.Guide)
	} else if f.Guide != "" {
		system = append(system, "Prompting guide for "+f.Model+", only for what it can show and move, never for its labels or markers:\n"+f.Guide)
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
	add("Taste profile:", f.Steering, likeCharacters)
	add("What they told Chat about their taste:", f.Notes, likeCharacters)
	if p := f.Project; p != nil {
		add("Project brief ("+p.Name+"):", p.Lines, 2000)
		add("The project's saved characters:", f.Characters, 2000)
		add("What was added to the project to start from:", f.Sources, likeCharacters)
	}
	// The idea was named from all their likes (Brief), so its writer sees only the one it builds on.
	if f.Basis != "" && len(f.Liked) > 0 {
		const lead = "Basis: "
		rendered := ""
		if caption := wording.Line(f.Liked[0].Caption, lineCharacters); caption != "" {
			rendered = " Rendered: " + caption
		}
		add("The liked prompt it builds on:", []string{lead + wording.Line(f.Liked[0].Prompt, likeCharacters-len(lead)-len(rendered)) + rendered}, likeCharacters)
	}
	if f.Context != "" {
		user = append(user, "Of the basis, as data:\n"+f.Context)
	}
	add("People they saved as characters, whom nobody in this idea may be or look like:", f.Saved, lineCharacters)
	if loras := target.LoRASelection(f.LoRAs, f.Offered); loras != "" {
		user = append(user, loras)
	}
	if len(f.LoRAs) > 0 {
		user = append(user, "What each loaded LoRA changes stays clearly visible.")
	}
	user = append(append(user, f.aims()...), f.writes(idea))
	return []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: strings.Join(user, "\n")}}
}

// Brief asks b, which holds what Studio knows of the account, for the one idea, from what its writer is given.
func (f Fresh) Brief(b Brief) Brief {
	b.Kind, b.Model, b.Guide, b.Unwanted = f.Kind, f.Model, f.Guide, f.unwanted
	b.Goal = strings.Join(append([]string{"Each idea is one new " + f.Kind + " for this person."}, f.aims()...), " ")
	b.About = prompts.Lines(target.LoRASelection(f.LoRAs, f.Offered), target.Strengths(f.Model, f.Strengths))
	b.Taste = slices.Clone(f.Steering)
	for _, note := range f.Notes {
		b.Taste = append(b.Taste, "Their note: "+note)
	}
	var given []string
	liked := f.Liked
	if f.Basis != "" {
		given, liked = append(given, "Basis: "+f.Basis), liked[min(1, len(liked)):]
		if f.Context != "" {
			given = append(given, "Of the basis: "+f.Context)
		}
	}
	b.Likes = nil
	for _, l := range liked {
		b.Likes = append(b.Likes, cmp.Or(l.Caption, l.Prompt))
	}
	if p := f.Project; p != nil {
		given = append(given, p.Context)
		if len(f.Characters) > 0 {
			given = append(given, "The project's saved characters:\n"+strings.Join(f.Characters, "\n"))
		}
		if len(f.Sources) > 0 {
			given = append(given, "Added to the project to start from:\n"+strings.Join(f.Sources, "\n"))
		}
	}
	b.Context = strings.Join(given, "\n")
	b.Recent = wording.Distinct(append(slices.Clone(f.Recent), b.Recent...), RecentIdeas)
	b.Beside = append(slices.Clone(f.Disliked), b.Beside...)
	return b
}

// writes asks for the prompt of the chosen idea.
func (f Fresh) writes(idea string) string {
	shape := `{"hook": "<what makes someone stop on it>", "prompt": "<the prompt>", "title": "<a title>", "aspect": "<w:h>"`
	if len(f.Offered) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	if len(f.Characters) > 0 {
		shape += `, "characters": ["<the name of each saved character the prompt shows>"]`
	}
	return prompts.Lines(`In "hook", say briefly what makes someone stop on the idea.`,
		`In "title", name the idea in two to five Title Case words, without medium, camera or style.`,
		`In "aspect", choose a w:h aspect ratio that suits it, favoring any shape in their taste profile.`,
		"Write the prompt of exactly this idea, keeping its subject, action and place: "+idea, prompts.JSON(shape+"}"))
}

var (
	// label is a format's section label, such as "integrated_multimodal_description:".
	label = regexp.MustCompile(`(?m)^\W*[A-Za-z]+(?:_[A-Za-z]+)+\s*:`)
	// layout finds a prompt asking for several pictures in one, and listed lines in one written as a
	// list of moments or subjects.
	layout = regexp.MustCompile(`(?i)\b(?:collages?|split[- ](?:screens?|frames?)|diptychs?|triptychs?|contact sheets?|photo ?strips?|storyboards?|comic (?:strips?|panels?)|mood ?boards?|(?:multi|multiple|several|two|three|four|six|nine) (?:panels?|images|photos|pictures)|(?:image|photo|picture) grids?|before[- ]and[- ]after (?:shots?|images?|photos?|pictures?|comparison))\b`)
	listed = regexp.MustCompile(`(?m)^\s*(?:[-*•]|\d+[.)])\s`)
)

// Problem says why a written prompt can't be used, or "" when it can: it is empty, carries a
// format's labels or markers, names something their taste never includes, copies a liked prompt,
// or repeats or opens like a recent idea.
func (f Fresh) Problem(prompt string) string {
	if prompt == "" {
		return "Your reply had no usable prompt."
	}
	if label.MatchString(prompt) || h3.Descriptive(prompt) != prompt {
		return "Your prompt carries a format's labels or markers; write plain descriptive prose."
	}
	if m := layout.FindString(prompt); m != "" && (f.Project == nil || !layout.MatchString(f.Project.Shows)) {
		return `Your prompt asks for "` + m + `"; describe one single picture of one moment.`
	}
	if len(listed.FindAllString(prompt, 2)) > 1 {
		return "Your prompt is a list; describe one single picture of one moment in plain prose."
	}
	if found := prompts.RefersBack(prompt); found != "" {
		return `Your prompt refers to another prompt ("` + found + `"); write it to stand on its own.`
	}
	if why := f.unwanted(prompt); why != "" {
		return why
	}
	people := strings.Join(f.Characters, " ")
	own := wording.Normalised(prompt)
	for _, l := range f.Liked {
		if wording.Normalised(l.Prompt) == own {
			return "You copied a liked prompt."
		}
	}
	for i, earlier := range f.Recent {
		other := wording.Normalised(earlier)
		// Ideas that share a character share their appearance, so only the rest of each is compared.
		if other == own || people == "" && opening(own) != "" && opening(own) == opening(other) || (i < 40 && wording.Overlap(own, other, people) >= wording.Repeating) {
			return "You repeated a recent idea."
		}
	}
	return ""
}

// unwanted says what their taste rules out of a text, but for what they dislike and the project's
// brief names, or "".
func (f Fresh) unwanted(prompt string) string {
	if i := slices.IndexFunc(f.Excluded, func(phrase string) bool { return taste.Excluded(prompt, []string{phrase}) }); i >= 0 {
		return `Your prompt includes "` + f.Excluded[i] + `", which their taste says never to include.`
	}
	people := strings.Join(f.Characters, " ")
	if i := slices.IndexFunc(f.Avoided, func(phrase string) bool {
		return taste.Excluded(prompt, []string{phrase}) &&
			(f.Project == nil || !taste.Excluded(f.Project.Shows+" "+people, []string{phrase}))
	}); i >= 0 {
		return `Your prompt includes "` + f.Avoided[i] + `", which their taste dislikes.`
	}
	return ""
}

// firstWords is how many words a written prompt may share with the start of a recent idea
// before it counts as a repeat, as a writer stuck on one stock scene opens each
// prompt alike.
const firstWords = 5

// opening is a normalised text's first firstWords words, or "" when it has fewer.
func opening(text string) string {
	words := strings.Fields(text)
	if len(words) < firstWords {
		return ""
	}
	return strings.Join(words[:firstWords], " ")
}

// Fresh writes the prompt of the idea chosen for f, which nearly copies nothing of b (Copies), and returns why it was
// compared by words where it wasn't by meaning. An unusable reply is rewritten once.
func (c Compiler) Fresh(ctx context.Context, f Fresh, b Brief, idea string) (written FreshPrompt, lost string, err error) {
	const retry = "Keep the idea and play it out differently, in its action, setting details and composition; do not paraphrase the rejected prompt."
	written, by, err := asking.Write(asking.WithJob(ctx, "dream"), f.Messages(idea), c.Ask, func(written *FreshPrompt) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		if wrong := f.Problem(written.Prompt); wrong != "" {
			return wrong + " " + retry
		}
		var copies []int
		if copies, lost = c.Copies(ctx, b, []string{written.Prompt}); len(copies) > 0 {
			return "You repeated a recent idea. " + retry
		}
		return ""
	})
	written.By = by
	return written, lost, err
}
