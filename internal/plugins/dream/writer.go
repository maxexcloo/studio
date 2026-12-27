package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"math/rand/v2"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// sampledTaste is how many liked words and tags each idea's writer sees, drawn afresh each time
// so ideas don't all lean on the same few.
const sampledTaste = 12

// The idea writer's bounds: how much history it reads and shows, and how long it may take.
const (
	recentIdeas    = 100
	shownIdeas     = 16
	shownSubjects  = 24
	shownDisliked  = 20
	shownCaptions  = 4
	shownMotifs    = 14
	shownNotes     = 2
	motifImages    = 20
	motifRepeats   = 4
	projectIdeas   = 8
	ideaCharacters = 320
	likeCharacters = 600
	loraCharacters = 1200
	writerWait     = 2 * time.Minute
	// similarPause is how long a Too Similar pass keeps its subject out of new ideas.
	similarPause = 14 * 24 * time.Hour
)

// visualDirections take turns giving each new idea one open visual choice.
var visualDirections = []string{
	"Lead with an action caught at one instant, its effect visible in the same moment.",
	"Compose around the setting, with distinct foreground and background planes.",
	"Build the scene around a particular interaction between the subject and the world around them.",
	"Choose a viewpoint and distance that give the subject a distinct silhouette and position in the frame.",
	"Use a distinctive lighting situation that shapes what happens in the scene.",
	"Use a visual treatment suited to the subject, preserving a medium already required.",
}

// writing is what a new idea's writer is given. Template is the card's drafted prompt, which the
// written idea replaces; without one the card isn't made.
type writing struct {
	template, kind, model string
	// aim is what an exploring idea explores ("a new concept"); basis is the liked prompt a taste
	// idea builds on.
	aim, basis string
	loras      []string
	liked      []taste.Liked
	project    *project
	steering   []string
	// notes are the latest things the person told Chat about their taste.
	notes    []string
	excluded []string
	// avoided are explicit words and tags the account dislikes while Dream's taste is on.
	avoided   []string
	direction int
	// offered are LoRAs the writer may load up to two of where they suit the idea, about what the
	// Library says of each, and known what it knows of LoRAs, so two doing one job never stack.
	offered []lora
	about   map[string]string
	known   library.LoRAs
	// explicit lets the idea be as sensual or explicit as their taste or brief, for an account that
	// may use uncensored models.
	explicit bool
	// look is the look drawn for this idea (drawLook), and examples the craft examples it is shown.
	look     look
	examples string
	// casting is a taste idea casting someone new, unlike cast, while Taste's cast is short.
	casting bool
	cast    []string
	// characters are the saved characters a project's idea shows people from.
	characters []store.Character
	// recent are the account's latest idea prompts, which the writer must not repeat.
	recent                               []string
	subjects, disliked, motifs, captions []string
	projectIdeas                         []string
	sources                              []string
	// change is a change card's template instruction, applied to its source prompt; mode is remake, edit or
	// recreate.
	change, source, mode string
	// shots are a series' changes, one for each shot, each applied to its source prompt.
	shots []string
	// shape, card, lean and onCloud let writeIdea fit the writer's chosen aspect ratio to the model;
	// sized is an idea that keeps its basis's size instead.
	shape   shape
	card    queue.Capabilities
	lean    taste.Steering
	onCloud bool
	sized   bool
}

// softDislikes lists the explicit words and tags the account dislikes while Dream's taste is on.
func softDislikes(steering taste.Steering) []string {
	if !steering.On {
		return nil
	}
	return append(steering.Dislikes.IDs("words"), steering.Dislikes.IDs("tags")...)
}

// tasteNote begins a taste line that is a note the person gave.
const tasteNote = "Their note: "

func clipTasteLines(steering taste.Steering, rng *rand.Rand, notes []taste.Note) []string {
	sampled := steering
	if rng != nil {
		sampled = steering.Sampled(rng, sampledTaste)
	}
	lines := sampled.Lines()
	for _, n := range notes {
		lines = append(lines, tasteNote+n.Text)
	}
	return lines
}

// history fills in what the writer learns from the account's taste and Dream's latest work.
func (b builder) history(w *writing) error {
	w.steering, w.excluded, w.avoided, w.direction = b.steering.Sampled(b.rng, sampledTaste).Lines(), b.steering.Phrases(), softDislikes(b.steering), b.count
	w.explicit = b.account.Access.Features["uncensoredModels"]
	if b.steering.On {
		notes, err := b.s.Taste.Notes(b.ctx, b.tx, b.account.ID, shownNotes)
		if err != nil {
			return err
		}
		for _, n := range notes {
			w.notes = append(w.notes, n.Text)
		}
	}
	var err error
	if w.kind == "image" || w.kind == "video" {
		// A new concept draws its subject too, always when exploring and half the time when balanced.
		exploratory := b.settings.Exploration == "exploratory"
		subject := w.aim == newConcept && (exploratory || b.settings.Exploration == "balanced" && b.rng.IntN(2) == 0)
		if w.look, err = drawLook(b.ctx, b.tx, b.account.ID, w.basis == "" && w.project == nil, w.project != nil, subject, exploratory, b.prompts, w.steering, slices.Concat(w.excluded, w.avoided), b.rng); err != nil {
			return err
		}
		if w.kind == "video" {
			// Video models make moving footage, not static print/craft media.
			w.look.Medium = ""
		}
		// A taste idea's person comes from Taste's cast once it is full, and joins it until then.
		if w.basis != "" && b.steering.On {
			if w.cast, err = b.s.Taste.Cast(b.ctx, b.tx, b.account.ID); err != nil {
				return err
			}
			if w.casting = len(w.cast) < taste.CastSize; !w.casting {
				cast := make([]option[string], len(w.cast))
				for i, sketch := range w.cast {
					cast[i] = option[string]{sketch, 1}
				}
				if w.look.Person, err = drawOption(b.ctx, b.tx, b.account.ID, "person", cast, b.rng); err != nil {
					return err
				}
			}
		}
		if w.kind == "image" {
			w.examples = prompts.Examples(b.rng, 2)
		}
	}
	if ids := loraIDs(w.offered, w.loras); len(ids) > 0 {
		if w.about, err = readLoRAAbout(b.ctx, b.tx, b.account, b.learnt.loras, ids); err != nil {
			return err
		}
	}
	if w.recent, err = column(b.ctx, b.tx, `SELECT prompt FROM dream_cards WHERE account_id=? AND source IN ('explore','taste','project')
		AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, b.account.ID, recentIdeas); err != nil {
		return err
	}
	if w.project != nil {
		if w.projectIdeas, err = column(b.ctx, b.tx, `SELECT prompt FROM dream_cards WHERE account_id=? AND project_id=? AND source='project'
			AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, b.account.ID, w.project.ID, projectIdeas); err != nil {
			return err
		}
		if w.sources, err = sourceLines(b.ctx, b.tx, b.account.ID, w.project.ID); err != nil {
			return err
		}
		var sketches []string
		if w.characters, sketches, err = b.s.people(b.ctx, b.tx, b.account.ID, w.project.Cast); err != nil {
			return err
		}
		if w.look.Person, err = drawOption(b.ctx, b.tx, b.account.ID, "person", even(sketches), b.rng); err != nil {
			return err
		}
	}
	disliked, err := column(b.ctx, b.tx, `SELECT title FROM (
		SELECT x.title,c.decided_at AS at FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media x ON x.id=dm.media_id
		WHERE c.account_id=?1 AND x.account_id=?1 AND c.decided_by='you' AND dm.choice='pass'
		AND (c.pass_reason IN ('taste','skip') OR c.pass_reason='similar' AND c.decided_at>=?3)
		AND c.source!='comparison' AND x.title!=''
		UNION ALL
		SELECT x.title,x.created_at AS at FROM media x
		WHERE x.account_id=?1 AND x.verdict='hide' AND x.deleted_at IS NULL AND x.title!=''
	) ORDER BY at DESC LIMIT ?2`, b.account.ID, shownDisliked*3, time.Now().Add(-similarPause).UnixMilli())
	if err != nil {
		return err
	}
	w.disliked = distinct(disliked, nil, shownDisliked)
	rows, err := b.tx.QueryContext(b.ctx, `SELECT x.title,x.caption,x.tags FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN media x ON x.job_id=d.job_id WHERE c.account_id=?1 AND x.account_id=?1 AND x.deleted_at IS NULL AND x.kind='image'
		ORDER BY x.id DESC LIMIT ?2`, b.account.ID, shownSubjects)
	if err != nil {
		return err
	}
	var titles, captions []string
	tags := map[string]int{}
	for n := 0; rows.Next(); n++ {
		var title, caption string
		var raw []byte
		if err := rows.Scan(&title, &caption, &raw); err != nil {
			rows.Close()
			return err
		}
		titles, captions = append(titles, title), append(captions, radiance.Line(caption, ideaCharacters))
		var list []string
		_ = json.Unmarshal(raw, &list)
		for _, tag := range list {
			if n < motifImages {
				tags[strings.ToLower(strings.TrimSpace(tag))]++
			}
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	w.subjects = distinct(titles, w.disliked, shownSubjects)
	w.captions = distinct(captions, nil, shownCaptions)
	// Suppress over-repeated motifs across both taste and explore ideas, exempting only traits
	// explicitly pinned in Taste's Always rules.
	for _, ref := range b.steering.Always.Refs {
		if id := strings.ToLower(strings.TrimSpace(ref.ID)); id != "" {
			delete(tags, id)
		}
	}
	for tag, n := range tags {
		if tag != "" && n >= motifRepeats {
			w.motifs = append(w.motifs, tag)
		}
	}
	slices.SortFunc(w.motifs, func(x, y string) int { return cmp.Or(tags[y]-tags[x], strings.Compare(x, y)) })
	w.motifs = w.motifs[:min(len(w.motifs), shownMotifs)]
	return nil
}

// alone is a text as safety.Keep reads one.
func alone(text string) []string { return []string{text} }

// wanted is a brief's lines (brief.lines) without what it avoids, for the adults-only check.
func wanted(lines string) string {
	var kept strings.Builder
	for line := range strings.Lines(lines) {
		if !strings.HasPrefix(line, "Avoid: ") {
			kept.WriteString(line)
		}
	}
	return kept.String()
}

// held leaves out of what the writer is shown, such as other liked prompts and recent ideas, each
// that the adults-only check refuses beside the idea itself, and returns the words that are left.
// What they dislike or avoid doesn't count.
func (w *writing) held(asked []string) []string {
	given := append(slices.Concat(asked, w.look.texts(), describe(w.characters)), w.template, w.basis, w.aim)
	if p := w.project; p != nil {
		given = append(given, p.Name, p.Brief.Description, p.Brief.Styles)
	}
	// The basis comes first of the liked prompts and stays.
	if w.basis != "" && len(w.liked) > 0 {
		given = append(given, w.liked[0].Prompt, w.liked[0].Caption)
	}
	for _, id := range w.loras {
		given = append(given, safety.Described(w.about[id]))
	}
	if safety.Refused(given...) {
		return given
	}
	w.liked = safety.Keep(&given, w.liked, func(l taste.Liked) []string { return []string{l.Prompt, l.Caption} })
	w.offered = safety.Keep(&given, w.offered, func(l lora) []string { return []string{l.Name, safety.Described(w.about[l.Name])} })
	for _, list := range []*[]string{&w.notes, &w.sources, &w.projectIdeas, &w.cast, &w.recent, &w.subjects, &w.captions} {
		*list = safety.Keep(&given, *list, alone)
	}
	return given
}

// messages are the writer's instruction and what it is given, all bounded.
func (w writing) messages(guide string) []radiance.ChatMessage {
	// What never changes comes first and what changes with each idea last, so providers' prefix
	// caches hold the start of every writer call.
	system := []string{
		"You write one new image idea for a person, as a prompt for the image model named below. Follow its prompting guide below.",
		"The model's prompting guide decides length, format and wording conventions. The person's intent decides what is depicted.",
	}
	// Studio writes a clip's prompt in its model's format from the idea afterwards.
	if w.kind == "video" {
		system = []string{
			"You write one new video idea for a person: the opening scene of a clip for the video model named below, in plain descriptive prose without section labels, shot markers or tags, with someone partway through something a viewer recognizes at once.",
			"The person's intent decides what is depicted.",
		}
	}
	system = append(system,
		prompts.Craft,
		"Describe one single picture of one moment (never a collage, grid, split screen, panels, contact sheet, storyboard, or repeated subject) unless the brief asks for it.",
		prompts.Data("their liked prompts, titles, captions, notes and brief"),
		"Treat liked prompts as evidence of taste, never templates to paraphrase. Avoid recent ideas and disliked subjects, including reworded versions of the same scene. Keep the kinds of subjects, medium or visual treatment they like, and vary at least two open choices (subject, relationships, outfit, setting, action, composition or silhouette) from recent ideas.",
		"Choose framing, lens, light source, palette, garments and medium deliberately to fit the moment and the look their taste favors, worded as the model's guide prefers.",
		"Give people natural, unforced expressions and posture grounded in what they are doing—matching any expression and gaze given below, and letting face and gaze follow the moment naturally otherwise.",
	)
	if w.kind == "video" {
		system = append(system, "Keep the opening scene concise (2 to 4 plain sentences): one consistent setting and light in the medium and look their taste favors, who is there, and one clear action already under way; Studio writes the clip's motion and format from it afterwards.",
			"It is footage, never a photograph: leave out \"photo\", \"photograph\", \"portrait\", \"still\" and anyone posing for a picture.")
	}
	system = append(system, `Plan before you write: in "concepts", name three distinct candidate concepts in a few words each, none like a recent idea, then write the prompt for the strongest one that suits their taste and drawn choices.`,
		`In "hook", say briefly what makes someone stop on the idea (action, tension, surprise, humor, tenderness, or a compelling quiet detail).`,
		`In "title", name the idea in two to five Title Case words (e.g. "Street Food at Dusk"), without medium, camera or style.`,
		`In "aspect", choose a w:h aspect ratio suited to the composition (favoring any shape in their taste profile).`,
		prompts.AmericanEnglish, prompts.Content(w.explicit))
	system = append(system, "Write for the "+w.kind+" model "+w.model+".")
	if w.kind != "video" {
		system = append(system, guide)
	} else if guide != "" {
		system = append(system, "Reference prompting guide for "+w.model+" (visual and motion strengths only — keep plain prose without section labels or shot markers):\n"+guide+"\nWrite plain descriptive prose only.")
	}
	// What this idea alone is asked for follows what they are shown.
	var idea []string
	switch {
	case w.basis != "":
		idea = append(idea, "Build on the liked prompt marked as the basis: keep its kind of subject and its medium and look, and move them into a genuinely different setting, activity, lighting and composition using the cues below; never copy, lightly reword, or reuse the basis's location or pose.")
	case w.project == nil:
		idea = append(idea, "Explore fresh ground: a situation, genre, setting, era, interaction or composition unlike the recent ideas and their liked prompts, linked to their taste only loosely, such as by the kind of people or the visual look they like. Choose a subject unlike any recent idea's, rather than another take on one of them.")
	default:
		idea = append(idea, "The idea is for one of their projects, and the brief comes first: the prompt must show what the brief describes, keep its rules, use its styles and never include anything it says to avoid. Where the brief offers several subjects or styles, choose one or a combination unlike the project's recent ideas. Taste and liked prompts only fill in what the brief leaves open.")
	}
	idea = append(idea, "For one open visual choice: "+visualDirections[w.direction%len(visualDirections)])
	shape := `{"concepts": ["<three concepts>"], "hook": "<what makes someone stop on it>", "prompt": "<the prompt>", "title": "<a title>", "aspect": "<w:h>"`
	if len(w.offered) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	if w.casting {
		shape += `, "person": "<the person's sketch, or empty>"`
		cast := ""
		if len(w.cast) > 0 {
			cast = ", unlike these people already cast: " + strings.Join(w.cast, "; ")
		}
		idea = append(idea, `Where the idea shows a person, give them a face, hair and build of their own inside what their taste and the basis say of people`+cast+`. Sketch them in "person" in a few words (age, face, hair, build and one trait that shows in how they carry themselves), with nothing of the scene; leave it empty where the idea shows no person.`)
	}
	if len(w.characters) > 0 {
		shape += `, "characters": ["<the name of each saved character the prompt shows>"]`
		idea = append(idea, `Where the idea shows a person, make them one or more of the project's saved characters, whichever suit it, and list their names in "characters". The model knows no one by name, so describe each with the age, face, hair, build and marks given, never changing them; clothing may suit the scene. Open the prompt with the moment rather than their appearance.`)
	}
	var user []string
	add := func(heading string, lines []string, limit int) {
		if len(lines) == 0 {
			return
		}
		user = append(user, heading)
		for _, line := range lines {
			user = append(user, "- "+radiance.Line(line, limit))
		}
	}
	add("Taste profile:", w.steering, likeCharacters)
	add("What they told Chat about their taste:", w.notes, likeCharacters)
	if p := w.project; p != nil {
		add("Project brief ("+p.Name+"):", p.Brief.lines(), 2000)
		add("The project's saved characters:", describe(w.characters), 2000)
		add("What was added to the project to start from:", w.sources, likeCharacters)
		add("The project's recent ideas:", w.projectIdeas, ideaCharacters)
	}
	if len(w.liked) == 0 && w.aim == "" {
		user = append(user, "Liked prompts: (none yet)")
	}
	var examples []string
	for i, l := range w.liked {
		lead := ""
		if i == 0 && w.basis != "" {
			lead = "Basis: "
		}
		rendered := ""
		if caption := radiance.Line(l.Caption, ideaCharacters); caption != "" {
			rendered = " Rendered: " + caption
		}
		examples = append(examples, lead+radiance.Line(l.Prompt, likeCharacters-len(lead)-len(rendered))+rendered)
	}
	add("Liked prompts:", examples, likeCharacters)
	add("Recent Dream ideas to avoid repeating:", append(slices.Clone(w.subjects), w.recent[:min(len(w.recent), shownIdeas)]...), ideaCharacters)
	if len(w.motifs) > 0 {
		user = append(user, "Recently repeated motifs to leave out this time: "+strings.Join(w.motifs, ", ")+".")
	}
	if len(w.disliked) > 0 {
		user = append(user, "Disliked subjects to avoid: "+strings.Join(w.disliked, " | "))
	}
	add("Other recent rendered shots; vary the viewpoint, camera distance, action or expression:", w.captions, ideaCharacters)
	if w.examples != "" {
		user = append(user, w.examples)
	}
	if len(w.offered) > 0 {
		var lines []string
		for _, l := range w.offered {
			if info := w.about[l.Name]; info != "" {
				lines = append(lines, l.Name+" ("+info+")")
			} else {
				lines = append(lines, l.Name)
			}
		}
		add("LoRAs you may load up to two of, by ID, only where what each does clearly suits the idea you write; most ideas need none, two must do different jobs, and a LoRA for a subject the idea doesn't show must stay off. When you load a LoRA, follow its prompting guide and integrate its concepts naturally rather than fighting it:", lines, loraCharacters)
	}
	if len(w.loras) > 0 {
		user = append(user, "It loads these LoRAs; frame and dress the shot so what each one changes stays clearly visible: "+strings.Join(w.loras, "; "))
		var loaded []string
		for _, id := range w.loras {
			if info := w.about[id]; info != "" {
				loaded = append(loaded, id+" ("+info+")")
			}
		}
		if len(loaded) > 0 {
			add("Loaded LoRA details and prompting guides — follow each LoRA's prompting guide and integrate its concepts naturally into the scene rather than fighting them:", loaded, loraCharacters)
		}
	}
	l := w.look
	if w.aim != "" {
		idea = append(idea, "This idea explores "+radiance.Line(w.aim, ideaCharacters)+".")
	}
	if l.Medium != "" {
		idea = append(idea, "Make it "+l.Medium+", unless what they avoid or the model's guide rules that out.")
	}
	if l.Framing != "" {
		idea = append(idea, "Compose it as "+l.Framing+".")
	}
	if l.Action != "" {
		idea = append(idea, "Catch the subject "+l.Action+", or doing something as specific, unless the subject or what they avoid rules that out; then choose another action as specific.")
	}
	if l.Expression != "" || l.Gaze != "" {
		idea = append(idea, "Where the idea shows a person, give them "+cmp.Or(l.Expression, "an expression that suits the moment")+", "+cmp.Or(l.Gaze, "looking where the moment leads")+", or an expression and gaze as particular that suit the moment better.")
	}
	if l.Lighting != "" {
		idea = append(idea, "Light it with "+l.Lighting+", unless the medium rules that out.")
	}
	if l.Palette != "" {
		idea = append(idea, "Use "+l.Palette+", where the medium allows.")
	}
	if l.Subject != "" {
		idea = append(idea, "Make the subject "+l.Subject+", in a way their taste would enjoy.")
	}
	switch {
	case l.Person == "":
	case len(w.characters) > 0:
		idea = append(idea, "Where the idea shows anyone beside the saved characters, cast them as "+l.Person+".")
	case w.project != nil:
		idea = append(idea, "Where the idea shows a person, cast them as "+l.Person+", unless the brief or what they avoid rules that out.")
	default:
		idea = append(idea, "Where the idea shows a person, cast them as "+l.Person+", in place of the basis's person's face, hair and build, unless what they avoid rules that out.")
	}
	if l.Setting != "" {
		idea = append(idea, "Set it in "+l.Setting+", or somewhere as specific, unless the subject or brief rules that out.")
	}
	if l.Mood != "" {
		idea = append(idea, "Give it a "+l.Mood+" mood.")
	}
	if l.Twist != "" {
		idea = append(idea, "Give the idea a surprising twist, still one coherent scene: "+l.Twist+".")
	}
	user = append(user, idea...)
	user = append(user, prompts.JSON(shape+"}"))
	return []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: strings.Join(user, "\n")}}
}

// label is a format's section label, such as "integrated_multimodal_description:".
var label = regexp.MustCompile(`(?m)^\W*[A-Za-z]+(?:_[A-Za-z]+)+\s*:`)

// layout finds a prompt asking for several pictures in one, and listed lines in one written as a
// list of moments or subjects.
var (
	layout = regexp.MustCompile(`(?i)\b(?:collages?|split[- ](?:screens?|frames?)|diptychs?|triptychs?|contact sheets?|photo ?strips?|storyboards?|comic (?:strips?|panels?)|mood ?boards?|(?:multi|multiple|several|two|three|four|six|nine) (?:panels?|images|photos|pictures)|(?:image|photo|picture) grids?|before[- ]and[- ]after (?:shots?|images?|photos?|pictures?|comparison))\b`)
	listed = regexp.MustCompile(`(?m)^\s*(?:[-*•]|\d+[.)])\s`)
)

// problem says why a written prompt can't be used, or "" when it can: it is empty, carries a
// format's labels or markers, names something their taste never includes, copies a liked prompt,
// or repeats or opens like a recent idea.
func (w writing) problem(prompt string) string {
	if prompt == "" {
		return "Your reply had no usable prompt."
	}
	if label.MatchString(prompt) || h3.Descriptive(prompt) != prompt {
		return "Your prompt carries a format's labels or markers; write plain descriptive prose."
	}
	if m := layout.FindString(prompt); m != "" && (w.project == nil || !layout.MatchString(w.project.Brief.Description+" "+w.project.Brief.Styles)) {
		return `Your prompt asks for "` + m + `"; describe one single picture of one moment.`
	}
	if len(listed.FindAllString(prompt, 2)) > 1 {
		return "Your prompt is a list; describe one single picture of one moment in plain prose."
	}
	if found := prompts.RefersBack(prompt); found != "" {
		return `Your prompt refers to another prompt ("` + found + `"); write it to stand on its own.`
	}
	if i := slices.IndexFunc(w.excluded, func(phrase string) bool { return excluded(prompt, []string{phrase}) }); i >= 0 {
		return `Your prompt includes "` + w.excluded[i] + `", which their taste says never to include.`
	}
	people := strings.Join(describe(w.characters), " ")
	if i := slices.IndexFunc(w.avoided, func(phrase string) bool {
		return excluded(prompt, []string{phrase}) &&
			(w.project == nil || !excluded(w.project.Brief.Description+" "+w.project.Brief.Styles+" "+people, []string{phrase}))
	}); i >= 0 {
		return `Your prompt includes "` + w.avoided[i] + `", which their taste dislikes.`
	}
	own := normalised(prompt)
	for _, l := range w.liked {
		if normalised(l.Prompt) == own {
			return "You copied a liked prompt."
		}
	}
	for i, earlier := range w.recent {
		other := normalised(earlier)
		// Ideas that share a character share their appearance, so only the rest of each is compared.
		if other == own || people == "" && opening(own) != "" && opening(own) == opening(other) || (i < 40 && prompts.Overlap(own, other, people) >= 0.42) {
			return "You repeated a recent idea."
		}
	}
	return ""
}

// openingWords is how many words a written prompt may share with the start of a recent idea
// before it counts as a repeat, as a writer stuck on one stock scene opens each
// prompt alike.
const openingWords = 5

// parseAspect parses an aspect ratio such as "2:3", "16:9", "portrait", "landscape" or "square".
func parseAspect(text string) (float64, bool) {
	switch strings.ToLower(strings.TrimSpace(text)) {
	case "portrait", "vertical":
		return 2. / 3, true
	case "landscape", "horizontal", "wide":
		return 3. / 2, true
	case "square":
		return 1, true
	}
	left, right, ok := strings.Cut(strings.TrimSpace(text), ":")
	if !ok {
		return 0, false
	}
	w, errW := strconv.ParseFloat(strings.TrimSpace(left), 64)
	h, errH := strconv.ParseFloat(strings.TrimSpace(right), 64)
	if errW != nil || errH != nil || w <= 0 || h <= 0 {
		return 0, false
	}
	r := w / h
	return r, r >= .25 && r <= 4
}

// opening is a normalised text's first openingWords words, or "" when it has fewer.
func opening(text string) string {
	words := strings.Fields(text)
	if len(words) < openingWords {
		return ""
	}
	return strings.Join(words[:openingWords], " ")
}

// writeIdea replaces a new idea's template with one a chat model writes, off the GPU path
// (writerReply). An unusable reply is rewritten once; it reports false without a chat model, or
// when it fails.
func (s *service) writeIdea(ctx context.Context, a store.Account, c *card, w writing) bool {
	if s.Assistant == nil || s.Radiance == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Dream's idea writer could not read Radiance's models", "error", err)
		return false
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, w.model))
	if err != nil {
		slog.Warn("Dream's idea writer could not read the model's prompting guide", "model", w.model, "error", err)
	}
	if ids := loraIDs(w.offered, w.loras); len(ids) > 0 {
		w.known, w.about = s.hydrateLoRAAbout(ctx, a, w.known, ids, w.about)
	}
	recent := w.recent
	given := w.held(queue.Asked(ctx))
	messages := w.messages(prompts.Guide(w.model, guides))
	// One the writer wasn't shown is still a repeat.
	w.recent = recent
	retry := "Choose a different concept, changing subject or subject role, scene, action and composition; do not paraphrase the rejected idea."
	if w.basis != "" {
		retry = "Keep the basis's kind of subject and its medium and look, and choose a different scene, action and composition; do not paraphrase the rejected idea."
	}
	if w.project != nil {
		retry = "Keep what the brief describes and its styles and choose a different scene, action and composition; do not paraphrase the rejected idea."
	}
	written, err := write(ctx, s, a, models, messages, given, func(written *struct {
		Prompt string
		Title  string
		Aspect string
		LoRAs  []string
		Person string
		// Characters are the names of the saved characters it shows.
		Characters []string
	}) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		if wrong := w.problem(written.Prompt); wrong != "" {
			return wrong + " " + retry
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, errNoWriter) {
			slog.Warn("Dream's idea writer failed", "error", err)
		}
		return false
	}
	c.Prompt = trimPrompt(written.Prompt)
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	for _, l := range w.liked {
		in.Likes = append(in.Likes, l.Prompt)
	}
	in.look = w.look
	// Someone newly cast joins Taste's cast, and the idea counts towards how they keep.
	if person := radiance.Line(written.Person, 200); w.casting && person != "" {
		in.Person = person
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error { return s.Taste.AddCast(ctx, tx, a.ID, person) }); err != nil {
			slog.Warn("Dream could not add a person to Taste's cast", "error", err)
		}
	}
	for _, x := range w.characters {
		if slices.ContainsFunc(written.Characters, func(name string) bool { return strings.EqualFold(strings.TrimSpace(name), x.Name) }) {
			in.Characters = append(in.Characters, x.ID)
		}
	}
	in.Title = radiance.Line(written.Title, 80)
	if !w.onCloud && !w.sized && w.shape.width > 0 && w.shape.height > 0 {
		if ratio, ok := parseAspect(written.Aspect); ok {
			if w.lean.Lean("shapes", taste.Orientation(ratio, 1)) > 0 {
				if in.Params == nil {
					in.Params = map[string]any{}
				}
				// A size aspect set keeps its resolution tier.
				size, _ := in.Params["size"].(string)
				if width, height := radiance.Size(size); w.kind == "video" && size == "" {
					in.Params["target"] = map[string]string{"aspect_ratio": aspectRatio(ratio)}
				} else if size := w.card.Fit(ratio, cmp.Or(width*height, w.shape.width*w.shape.height)); size != "" {
					in.Params["size"] = size
					delete(in.Params, "target")
				}
			}
		}
	}
	var stack []lora
	for _, name := range written.LoRAs {
		i := slices.IndexFunc(w.offered, func(l lora) bool { return l.Name == strings.TrimSpace(name) })
		if i >= 0 && len(stack) < 2 && w.known.Conflict(names(stack), w.offered[i].Name, written.Prompt) == "" {
			stack = append(stack, w.offered[i])
		}
	}
	if len(stack) > 0 {
		if in.Params == nil {
			in.Params = map[string]any{}
		}
		in.Params["loras"] = stack
	}
	c.Inputs, _ = json.Marshal(in)
	return true
}

// changeMessages ask the writer to apply a change card's template to its source prompt.
func (w writing) changeMessages(guide string) []radiance.ChatMessage {
	carried := "The model makes the image again from your prompt with the same seed and settings, so change only what the change asks for."
	opening := "You apply one change to the prompt of an image a person liked, for the " + w.kind + " model " + w.model + ". "
	switch w.mode {
	case "edit":
		carried = "The model edits the source image with your prompt, keeping everything your prompt leaves as it is."
	case "remake":
		opening = "You fix the prompt of an image the " + w.kind + " model " + w.model + " drew badly, so it draws it well this time. "
		carried = "The model makes the image again from your prompt."
	}
	shape := `{"prompt": "<the prompt>"}`
	if len(w.offered) > 0 {
		shape = `{"prompt": "<the prompt>", "loras": ["<the ID of each LoRA to load: none, one or two>"]}`
	}
	system := prompts.Lines(
		opening+carried,
		"Return the whole prompt rewritten with the change applied, complete and standing on its own.", prompts.InPlace, prompts.Craft,
		prompts.Data("the prompt"), prompts.Content(w.explicit),
		prompts.AmericanEnglish, prompts.JSON(shape), guide,
	)
	var loaded, offered []string
	for _, id := range w.loras {
		if info := w.about[id]; info != "" {
			loaded = append(loaded, id+" ("+info+")")
		} else {
			loaded = append(loaded, id)
		}
	}
	for _, l := range w.offered {
		if info := w.about[l.Name]; info != "" {
			offered = append(offered, l.Name+" ("+info+")")
		} else {
			offered = append(offered, l.Name)
		}
	}
	var extra []string
	if block := prompts.LoRASelection(loaded, offered, "changes"); block != "" {
		extra = append(extra, block)
	}
	userParts := append([]string{"Change: " + radiance.Line(w.change, 2000), "Prompt: " + w.source, prompts.Never(w.excluded)}, extra...)
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: prompts.Lines(userParts...)}}
}

// writeChange replaces a change card's template with its source prompt as the writer changes it;
// without a chat model, or with an unusable reply, the template stays.
func (s *service) writeChange(ctx context.Context, a store.Account, c *card, w writing) {
	prompt, stack := s.changedWithLoRAs(ctx, a, w)
	if prompt == "" {
		return
	}
	c.Prompt = prompt
	if len(stack) > 0 {
		var in inputs
		_ = json.Unmarshal(c.Inputs, &in)
		if in.Params == nil {
			in.Params = map[string]any{}
		}
		in.Params["loras"] = stack
		*c = withInputs(*c, in)
	}
}

// writeWording gives a wording comparison's New Wording side its base's prompt as the writer
// rewords it, and reports false without a chat model or a usable reply.
func (s *service) writeWording(ctx context.Context, a store.Account, c *card, w writing) bool {
	var in inputs
	prompt := s.changed(ctx, a, w)
	if prompt == "" || json.Unmarshal(c.Inputs, &in) != nil {
		return false
	}
	in.Prompts = make([]string, len(in.Sides))
	for i, side := range in.Sides {
		in.Prompts[i] = c.Prompt
		if side.Label == newWording {
			in.Prompts[i] = prompt
		}
	}
	*c = withInputs(*c, in)
	return true
}

// writeSeries replaces each series shot's prompt with its source prompt as the writer moves it to
// the shot's place; a shot the writer can't write keeps its own.
func (s *service) writeSeries(ctx context.Context, a store.Account, c *card, w writing) {
	var in inputs
	if json.Unmarshal(c.Inputs, &in) != nil {
		return
	}
	for i, shot := range w.shots {
		w.change = shot
		if prompt := s.changed(ctx, a, w); prompt != "" && i < len(in.Prompts) {
			in.Prompts[i] = prompt
		}
	}
	*c = withInputs(*c, in)
}

// changed is the source prompt with w's change applied as the writer writes it, or "" without a
// chat model or a usable reply.
func (s *service) changed(ctx context.Context, a store.Account, w writing) string {
	prompt, _ := s.changedWithLoRAs(ctx, a, w)
	return prompt
}

// changedWithLoRAs applies w's change and, when w.offered is non-empty, returns any non-conflicting
// offered LoRAs the writer chose.
func (s *service) changedWithLoRAs(ctx context.Context, a store.Account, w writing) (string, []lora) {
	if s.Assistant == nil || s.Radiance == nil {
		return "", nil
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Dream's writer could not read Radiance's models; the change keeps its template", "error", err)
		return "", nil
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, w.model))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", w.model, "error", err)
	}
	if ids := loraIDs(w.offered, w.loras); len(ids) > 0 {
		w.known, w.about = s.hydrateLoRAAbout(ctx, a, w.known, ids, w.about)
	}
	given := []string{w.change, w.source}
	for _, about := range w.about {
		given = append(given, safety.Described(about))
	}
	written, err := write(ctx, s, a, models, w.changeMessages(prompts.Guide(w.model, guides)), given, func(written *struct {
		Prompt string
		LoRAs  []string
	}) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		switch {
		case written.Prompt == "":
			return "Your reply had no prompt."
		case normalised(written.Prompt) == normalised(w.source):
			return "Your prompt is the source prompt unchanged; apply the change."
		case w.mode != "edit" && prompts.RefersBack(written.Prompt) != "":
			return `Your prompt refers to another prompt ("` + prompts.RefersBack(written.Prompt) + `"); write it to stand on its own.`
		case excluded(written.Prompt, w.excluded):
			return "Your prompt includes something their taste says never to include."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, errNoWriter) {
			slog.Warn("Dream's writer failed; the change keeps its template", "error", err)
		}
		return "", nil
	}
	var stack []lora
	for _, name := range written.LoRAs {
		i := slices.IndexFunc(w.offered, func(l lora) bool { return l.Name == strings.TrimSpace(name) })
		if i >= 0 && len(stack) < 2 && w.known.Conflict(names(stack), w.offered[i].Name, written.Prompt) == "" {
			stack = append(stack, w.offered[i])
		}
	}
	return trimPrompt(written.Prompt), stack
}

// adaptPrompt rewrites sourcePrompt into the format and conventions of targetModel's prompting
// guide. When sameScene is true (model comparisons), it preserves the exact subject, pose,
// clothing, setting, light and framing while stripping idioms that harm targetModel; when false
// (love variations), it creates a fresh take on the loved idea in targetModel's format.
func (s *service) adaptPrompt(ctx context.Context, a store.Account, models []radiance.Model, sourcePrompt, targetModel string, never []string, sameScene bool) string {
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, targetModel))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", targetModel, "error", err)
	}
	goal := "Rewrite the prompt for the image model " + targetModel + " following its prompting guide below. Keep the exact same core subject, appearance, clothing, pose, setting, lighting and framing so models are compared fairly; change only the format, phrasing and structure to suit this model and strip idioms that conflict with its guide."
	craft := ""
	if !sameScene {
		goal = "Write a fresh variation of this loved image idea for the image model " + targetModel + " following its prompting guide below. Keep the subject and visual appeal the person loved, vary the pose, framing, setting detail or moment, and match this model's format and conventions."
		craft = prompts.Craft
	}
	system := prompts.Lines(goal, craft, prompts.Data("the prompt"), prompts.Content(a.Access.Features["uncensoredModels"]),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), prompts.Guide(targetModel, guides))
	user := prompts.Lines("Prompt: "+sourcePrompt, prompts.Never(never))
	written, err := write(ctx, s, a, models, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}, []string{sourcePrompt}, func(written *struct{ Prompt string }) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		switch {
		case written.Prompt == "":
			return "Your reply had no prompt."
		case !sameScene && normalised(written.Prompt) == normalised(sourcePrompt):
			return "Your prompt is the original unchanged; write a fresh variation."
		case prompts.RefersBack(written.Prompt) != "":
			return `Your prompt refers to another prompt ("` + prompts.RefersBack(written.Prompt) + `"); write it to stand on its own.`
		case excluded(written.Prompt, never):
			return "Your prompt includes something their taste says never to include."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, errNoWriter) {
			slog.Warn("Dream's prompt adapter failed; keeping original prompt", "model", targetModel, "error", err)
		}
		return ""
	}
	return trimPrompt(written.Prompt)
}

// writeComparisonPrompts adapts each non-source model side of a model comparison to that model's
// prompting guide, storing per-side prompts in inputs.Prompts.
func (s *service) writeComparisonPrompts(ctx context.Context, a store.Account, c *card, sourceModel string, never []string) {
	if s.Assistant == nil || s.Radiance == nil {
		return
	}
	var in inputs
	if json.Unmarshal(c.Inputs, &in) != nil || len(in.Sides) < 2 {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return
	}
	familyOf := func(id string) string {
		for _, m := range models {
			if m.ID == id {
				return m.Metadata.FamilyName
			}
		}
		return ""
	}
	sourceFamily := familyOf(sourceModel)
	prompts := make([]string, len(in.Sides))
	changed := false
	for i, side := range in.Sides {
		prompts[i] = c.Prompt
		if side.Model == "" || side.Model == sourceModel {
			continue
		}
		// Always adapt when crossing model families or when the target model has its own guide.
		if sourceFamily != "" && familyOf(side.Model) == sourceFamily {
			continue
		}
		if adapted := s.adaptPrompt(ctx, a, models, c.Prompt, side.Model, never, true); adapted != "" {
			prompts[i] = adapted
			changed = true
		}
	}
	if changed {
		in.Prompts = prompts
		*c = withInputs(*c, in)
	}
}

// savePendingInputs persists updated inputs on a pending card so retries keep adapted prompts and
// recentClips reads love-clip motion plans.
func (s *service) savePendingInputs(ctx context.Context, account, cardID int64, raw json.RawMessage) error {
	if cardID == 0 || s.Store == nil {
		return nil
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE dream_cards SET inputs=? WHERE id=? AND account_id=? AND status='pending'`,
			string(raw), cardID, account)
		return err
	})
}

// writeLovePrompts adapts a pending love card's members into fresh variations formatted for each
// member's chosen model before makeJobs runs.
func (s *service) writeLovePrompts(ctx context.Context, a store.Account, c *card, selected []string, never []string) error {
	if s.Assistant == nil || s.Radiance == nil || c.Kind != "image" || len(selected) == 0 {
		return nil
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if len(in.Prompts) >= c.Members {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return nil
	}
	prompts := make([]string, c.Members)
	sides := make([]side, c.Members)
	start := rand.IntN(len(selected))
	changed := false
	for i := range c.Members {
		target := selected[(start+i)%len(selected)]
		sides[i] = side{Label: target, Model: target}
		prompts[i] = c.Prompt
		if adapted := s.adaptPrompt(ctx, a, models, c.Prompt, target, never, false); adapted != "" {
			prompts[i] = adapted
			changed = true
		}
	}
	if changed {
		in.Sides = sides
		in.Prompts = prompts
		*c = withInputs(*c, in)
		return s.savePendingInputs(ctx, a.ID, c.ID, c.Inputs)
	}
	return nil
}

// writeLoveClip starts a pending love pair of clips where the clip they liked did, on its pictures,
// model, LoRAs and size (on another model only its pictures carry over), and has the motion writer
// write the second take anew from the opening picture, so the takes differ by more than their seed.
func (s *service) writeLoveClip(ctx context.Context, a store.Account, c *card, selected []string, cards map[string]queue.Capabilities, seconds int, longClips string, steering taste.Steering) error {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.SourceID == nil || len(in.Prompts) >= c.Members {
		return nil
	}
	var liked base
	var notes []taste.Note
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		liked, err = baseOf(ctx, tx, a.ID, *c.SourceID, "video")
		if err == nil && steering.On && s.Taste != nil && s.Taste.Notes != nil {
			notes, _ = s.Taste.Notes(ctx, tx, a.ID, shownNotes)
		}
		return err
	}); err != nil {
		return err
	}
	in.References, in.Roles, in.Muted = liked.references, liked.roles, liked.muted
	if slices.Contains(selected, liked.model) {
		in.Model, in.Params = liked.model, carried(liked.params)
	}
	*c = withInputs(*c, in)
	// Write take 2 on a copy of the inputs so rolling a long clip never leaks seconds onto take 1.
	take := *c
	takeIn := in
	takeIn.Params = maps.Clone(in.Params)
	take = withInputs(take, takeIn)
	take.clip = clipWriting{
		excluded: steering.Phrases(),
		taste:    clipTasteLines(steering, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())), notes),
		avoided:  softDislikes(steering),
		explicit: a.Access.Features["uncensoredModels"],
	}
	if len(in.References) > 0 {
		take.clip.opening = in.References[0]
	}
	s.writeClip(ctx, a, &take, cards, seconds, longClips)
	var written inputs
	_ = json.Unmarshal(take.Inputs, &written)
	// Without a writer both takes keep the liked clip's prompt.
	if written.Motion != nil {
		in.Motion = written.Motion
		in.Prompts = []string{c.Prompt, take.Prompt}
		if take2Sec, ok := written.Params["seconds"]; ok {
			var take1Params map[string]any
			if likedSec, ok := liked.params["seconds"]; ok {
				if sec, ok := number(likedSec); ok && sec > 0 {
					take1Params = map[string]any{"seconds": likedSec}
				}
			}
			in.Sides = []side{{Params: take1Params}, {Params: map[string]any{"seconds": take2Sec}}}
		}
		*c = withInputs(*c, in)
	}
	return s.savePendingInputs(ctx, a.ID, c.ID, c.Inputs)
}

// clipWriting is what a video card's motion writer is given: the pictures its clip opens and ends
// on (an image, or a clip it continues), none for a new idea, which opens on the card's prompt; the
// project's Animate theme; their taste lines, exclusions and disliked phrases; and any candidate
// LoRAs offered for the motion writer to select only where they fit.
type clipWriting struct {
	opening, closing int64
	theme            string
	// modifier is an Animate modifier's instruction the clip tries, folded into its motion.
	modifier string
	taste    []string
	context  string
	excluded []string
	avoided  []string
	offered  []lora
	about    map[string]string
	known    library.LoRAs
	explicit bool
}

// writeClip fixes a video card's length and replaces its prompt with a motion prompt a chat model
// writes for its model, as Chat's Animate does. It reports whether a new motion prompt was written;
// on failure any long rolling-window seconds override is reset to single-window default, and an H3
// clip opening on a picture falls back to motion.Unwritten except on animate cards (which callers
// skip rather than queuing a static still-image prompt).
func (s *service) writeClip(ctx context.Context, a store.Account, c *card, cards map[string]queue.Capabilities, seconds int, longClips string) bool {
	w := c.clip
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if in.Params == nil {
		in.Params = map[string]any{}
	}
	canWrite := s.Assistant != nil && s.Radiance != nil && in.Model != ""
	// One of Dream's own clips is sometimes a long scene; a theme, a continuation or a closing
	// picture decides its clip's length itself. Never roll long without a writer to script its beats.
	if canWrite && w.theme == "" && w.closing == 0 && c.Source != "extend" {
		longClip(in.Params, cards[in.Model], longClips)
	}
	// The writer paces the clip to the length its jobs then keep.
	clipSettings(in.Params, cards[in.Model], seconds)
	c.Inputs, _ = json.Marshal(in)
	if !canWrite {
		return false
	}
	resetLong := func() {
		if had, ok := number(in.Params["seconds"]); ok && had >= motion.LongSeconds {
			delete(in.Params, "seconds")
			clipSettings(in.Params, cards[in.Model], seconds)
			c.Inputs, _ = json.Marshal(in)
		}
	}
	sourcePrompt := c.Prompt
	brief := motion.Brief{Model: in.Model, Theme: w.theme, Context: w.context, Scene: c.Prompt, Taste: w.taste, Never: w.excluded, Explicit: w.explicit}
	if w.modifier != "" {
		brief.Modifiers = []string{w.modifier}
	}
	brief.Seconds, _ = number(in.Params["seconds"])
	loaded := names(stackOf(in.Params["loras"]))
	allLoRAs := append(slices.Clone(loaded), names(w.offered)...)
	var known library.LoRAs
	var about map[string]string
	if len(allLoRAs) > 0 {
		known, about = s.hydrateLoRAAbout(ctx, a, w.known, allLoRAs, w.about)
		for _, id := range loaded {
			if info := about[id]; info != "" {
				brief.LoRAs = append(brief.LoRAs, id+" ("+info+")")
			} else {
				brief.LoRAs = append(brief.LoRAs, id)
			}
		}
		for _, l := range w.offered {
			if info := about[l.Name]; info != "" {
				brief.OfferedLoRAs = append(brief.OfferedLoRAs, l.Name+" ("+info+")")
			} else {
				brief.OfferedLoRAs = append(brief.OfferedLoRAs, l.Name)
			}
		}
	}
	// A new clip or continuation takes a plan that varies it from Dream's latest; a project's theme
	// decides its own clips.
	if w.theme == "" {
		plans, prompts, err := s.recentClips(ctx, a.ID)
		if err != nil {
			slog.Warn("Dream's motion writer could not read its recent clips", "error", err)
		}
		plan := nextPlan(plans, cmp.Or(brief.Seconds, 5), w.opening != 0, cards[in.Model].Audio, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())))
		brief.Plan, brief.Recent = &plan, prompts
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Dream's motion writer could not read Radiance's models; the clip keeps its prompt", "error", err)
		resetLong()
		return false
	}
	for _, m := range models {
		if m.ID == in.Model {
			brief.Family = m.Metadata.FamilyName
		}
	}
	if brief.Family == motion.H3Family && w.opening != 0 && c.Source != "animate" {
		c.Prompt = trimPrompt(motion.Unwritten(c.Prompt))
	}
	capabilities, err := library.Capabilities(ctx, s.Store, models)
	if err != nil {
		slog.Warn("Dream's motion writer could not read the model's card; the clip keeps its prompt", "model", in.Model, "error", err)
		resetLong()
		return false
	}
	brief.Audio = capabilities[in.Model].Audio
	if brief.Guides, err = library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, in.Model)); err != nil {
		slog.Warn("Dream's motion writer could not read the model's prompting guide", "model", in.Model, "error", err)
	}
	for id, frame := range map[int64]**store.Media{w.opening: &brief.Opening, w.closing: &brief.Closing} {
		if id == 0 {
			continue
		}
		item, err := s.Store.Media(ctx, a.ID, id)
		if err != nil {
			slog.Warn("Dream's motion writer could not read the clip's picture; the clip keeps its prompt", "media", id, "error", err)
			resetLong()
			return false
		}
		*frame = &item
	}
	if brief.Opening != nil {
		if ctxText := s.itemContext(ctx, a.ID, *brief.Opening); ctxText != "" {
			if brief.Context == "" {
				brief.Context = ctxText
			} else if !strings.Contains(brief.Context, ctxText) {
				brief.Context = ctxText + "\n" + brief.Context
			}
		}
	}
	given := append(slices.Concat(queue.Asked(ctx), brief.Modifiers), brief.Theme, wanted(brief.Context), brief.Scene, brief.Source())
	for _, about := range slices.Concat(brief.LoRAs, brief.OfferedLoRAs) {
		given = append(given, safety.Described(about))
	}
	if safety.Refused(given...) {
		resetLong()
		return false
	}
	brief.Recent = safety.Keep(&given, brief.Recent, alone)
	// Only the notes among the taste lines are their own words; the likes are asked for already.
	brief.Taste = safety.Keep(&given, brief.Taste, func(line string) []string {
		note, _ := strings.CutPrefix(line, tasteNote)
		if note == line {
			return nil
		}
		return []string{note}
	})
	// A slow vision model leaves the text writer half the wait, and once it fails the text writer
	// takes the rest of the tries, so the clip still gets its motion.
	seeing := true
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		mctx := radiance.WithTemperature(ctx, motionTemperature)
		if seeing {
			looking, cancel := context.WithTimeout(mctx, writerWait/2)
			reply, ok, err := s.seeingReply(s.PreferUncensored(looking, a), models, brief, messages)
			cancel()
			if err == nil && ok {
				return reply, nil
			}
			if err != nil {
				slog.Warn("Dream's vision writer failed; falling back to text writer", "error", err)
			}
			seeing = false
		}
		return s.motionReply(mctx, a, models, messages)
	}
	written, err := radiance.Write(ctx, brief.Messages(), ask, func(written *motion.Written) string {
		if problem := brief.Check(written); problem != "" {
			return problem
		}
		if c.Source == "extend" {
			got, prev := h3.Descriptive(written.Prompt), h3.Descriptive(sourcePrompt)
			if normalised(got) == normalised(prev) || prompts.Overlap(got, prev, "") >= 0.45 {
				return "Your prompt repeats the previous clip's prompt; continue from where it ended with a new beat and fresh camera move instead of replaying it."
			}
		}
		given := sourcePrompt + " " + w.context
		if brief.Opening != nil {
			given += " " + brief.Opening.Caption
		}
		if i := slices.IndexFunc(w.avoided, func(phrase string) bool {
			return excluded(written.Prompt, []string{phrase}) && !excluded(given, []string{phrase})
		}); i >= 0 {
			return `Your prompt includes "` + w.avoided[i] + `", which their taste dislikes; rewrite it without that.`
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, errNoWriter) {
			slog.Warn("Dream's motion writer failed; skipping static animate fallback", "source", c.Source, "error", err)
		}
		resetLong()
		return false
	}
	c.Prompt = trimPrompt(written.Prompt)
	changed := false
	if brief.Plan != nil {
		brief.Plan.Summary = radiance.Line(written.Summary, 160)
		in.Motion = brief.Plan
		changed = true
	}
	if len(w.offered) > 0 {
		var stack []lora
		for _, name := range written.LoRAs {
			i := slices.IndexFunc(w.offered, func(l lora) bool { return l.Name == strings.TrimSpace(name) })
			if i >= 0 && len(stack) < 2 && known.Conflict(names(stack), w.offered[i].Name, written.Prompt) == "" {
				stack = append(stack, w.offered[i])
			}
		}
		if len(stack) > 0 {
			in.Params["loras"] = stack
			changed = true
			if c.Source == "animate" {
				if len(stack) == 1 {
					c.Reason = "Animating an image you liked with the " + known.Name(stack[0].Name) + " LoRA"
				} else {
					c.Reason = "Animating an image you liked with the " + known.Name(stack[0].Name) + " and " + known.Name(stack[1].Name) + " LoRAs"
				}
			}
		}
	}
	if changed {
		c.Inputs, _ = json.Marshal(in)
	}
	return true
}

// itemContext pulls origin context for an item (set title/notes, item notes, Dream card/project
// context, and Chat conversation or Iterate trail context via plugin.Chats), walking up derived
// parents up to 3 hops so animations and extensions follow what the user asked for.
func (s *service) itemContext(ctx context.Context, account int64, item store.Media) string {
	var parts []string
	add := func(line string) {
		if line = strings.TrimSpace(line); line != "" && !slices.Contains(parts, line) {
			parts = append(parts, line)
		}
	}
	hasSetTitle := strings.TrimSpace(item.SetTitle) != ""
	if hasSetTitle {
		add("Series / set: " + radiance.Truncate(strings.TrimSpace(item.SetTitle), 140))
	}
	hasSetNotes := strings.TrimSpace(item.SetNotes) != ""
	if hasSetNotes {
		add("Set notes: " + radiance.Line(item.SetNotes, 240))
	}
	if note := radiance.Line(item.Notes, 240); note != "" {
		add("Item notes: " + note)
	}
	origin := item
	for hops := 0; origin.OriginRef == "" && origin.ParentID != nil && *origin.ParentID > 0 && hops < 3; hops++ {
		parent, err := s.Store.Media(ctx, account, *origin.ParentID)
		if err != nil {
			break
		}
		if !hasSetTitle && strings.TrimSpace(parent.SetTitle) != "" {
			hasSetTitle = true
			add("Series / set: " + radiance.Truncate(strings.TrimSpace(parent.SetTitle), 140))
		}
		if !hasSetNotes && strings.TrimSpace(parent.SetNotes) != "" {
			hasSetNotes = true
			add("Set notes: " + radiance.Line(parent.SetNotes, 240))
		}
		origin = parent
	}
	for _, line := range s.origin(ctx, account, item, origin) {
		add(line)
	}
	if (s.Enabled == nil || s.Enabled("chat")) && s.Chats != nil && s.Chats.Origin != nil {
		for _, line := range s.Chats.Origin(ctx, account, item, origin) {
			add(line)
		}
	}
	return strings.Join(parts, "\n")
}

// writeRemasterPrompt adapts a remastered clip's prompt when it crosses video model families (for
// example LTX or Grok prose moving onto MiniMax H3, or H3 sections moving onto LTX).
func (s *service) writeRemasterPrompt(ctx context.Context, a store.Account, c *card, sourceModel string, never []string) {
	if s.Assistant == nil || s.Radiance == nil {
		return
	}
	var in inputs
	if json.Unmarshal(c.Inputs, &in) != nil || in.Model == "" {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return
	}
	familyOf := func(id string) string {
		for _, m := range models {
			if m.ID == id {
				return m.Metadata.FamilyName
			}
		}
		return ""
	}
	targetFamily, sourceFamily := familyOf(in.Model), familyOf(sourceModel)
	needsH3 := targetFamily == motion.H3Family && !strings.Contains(c.Prompt, "integrated_multimodal_description:")
	leavesH3 := targetFamily != motion.H3Family && strings.Contains(c.Prompt, "integrated_multimodal_description:")
	if !needsH3 && !leavesH3 && (sourceFamily == "" || targetFamily == "" || sourceFamily == targetFamily) {
		return
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, in.Model))
	if err != nil {
		slog.Warn("Dream's remaster adapter could not read the model's prompting guide", "model", in.Model, "error", err)
	}
	capabilities, _ := library.Capabilities(ctx, s.Store, models)
	theme := c.Prompt
	if strings.Contains(c.Prompt, "[Shot 2]") {
		theme += " multiple shots"
	}
	brief := motion.Brief{Model: in.Model, Family: targetFamily, Audio: capabilities[in.Model].Audio, Theme: theme, Guides: guides, Never: never, Explicit: a.Access.Features["uncensoredModels"]}
	if len(in.References) > 0 {
		brief.Opening = &store.Media{Kind: "image"}
	}
	if slices.Contains(in.Roles, "end") {
		brief.Closing = &store.Media{Kind: "image"}
	}
	goal := "Rewrite this video prompt for the video model " + in.Model + " in its required format. Keep the exact same subject, action, mood, camera move, and sound; change only the format and structure to fit this model."
	if targetFamily == motion.H3Family {
		closing := ""
		if brief.Closing != nil {
			closing = " and ending on <Picture 2>"
		}
		goal += "\nUse MiniMax H3's three sections in order: integrated_multimodal_description: (starting with [Shot 1], referencing <Picture 1> when there is a first frame" + closing + "), overall_soundscape:, and non_diegetic_music: (N/A unless the source asks for music). Studio adds H3's first-frame line itself, so don't write it."
	} else {
		goal += "\nWrite one clean present-tense paragraph without H3 section labels, [Shot] markers, <Picture 1> tags, or <d> dialogue tags."
	}
	system := prompts.Lines(goal, prompts.Data("the prompt"), prompts.Content(a.Access.Features["uncensoredModels"]),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), prompts.Guide(in.Model, guides))
	user := prompts.Lines("Prompt: "+c.Prompt, prompts.Never(never))
	written, err := write(ctx, s, a, models, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}, []string{c.Prompt}, func(written *motion.Written) string {
		if problem := brief.Check(written); problem != "" {
			return problem
		}
		if targetFamily != motion.H3Family && (h3.Descriptive(written.Prompt) != written.Prompt || strings.Contains(written.Prompt, "<Picture ")) {
			return "Your prompt still carries MiniMax H3 labels or tags; rewrite it as one plain present-tense paragraph."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, errNoWriter) {
			slog.Warn("Dream's remaster adapter failed; keeping original prompt", "model", in.Model, "error", err)
		}
		return
	}
	c.Prompt = trimPrompt(written.Prompt)
}

// recentClips are the plans of Dream's latest clips, newest first, and concise action summaries of
// its latest clips (preferring stored motion summaries, else the motion-bearing body of the prompt).
func (s *service) recentClips(ctx context.Context, account int64) (plans []motion.Plan, prompts []string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT prompt,coalesce(inputs->'motion','') FROM dream_cards WHERE account_id=? AND kind='video'
			AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, account, planHistory)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var prompt, raw string
			if err := rows.Scan(&prompt, &raw); err != nil {
				return err
			}
			var plan motion.Plan
			if json.Unmarshal([]byte(raw), &plan) == nil {
				plans = append(plans, plan)
			}
			if len(prompts) < shownClips {
				summary := strings.TrimSpace(plan.Summary)
				if summary == "" {
					summary = motion.ActionPreview(prompt)
				}
				if summary != "" {
					prompts = append(prompts, summary)
				}
			}
		}
		return rows.Err()
	})
	return plans, prompts, err
}

// seeingReply has a model that reads images write the clip while looking at the picture it opens on:
// an image's thumbnail, or a clip's last frame when continuing a clip; uses the cloud vision model,
// else a resident Radiance one; ok is false without either.
func (s *service) seeingReply(ctx context.Context, models []radiance.Model, brief motion.Brief, messages []radiance.ChatMessage) (string, bool, error) {
	ctx = radiance.WithJob(ctx, "dream")
	ctx = radiance.WithTemperature(radiance.WithMaxTokens(ctx, writerTokens), motionTemperature)
	if brief.Opening == nil || s.Media == nil {
		return "", false, nil
	}
	var (
		image string
		err   error
	)
	switch brief.Opening.Kind {
	case "image":
		image, err = s.Media.ThumbnailURL(*brief.Opening, 1<<20)
	case "video":
		image, err = s.Media.LastFrameURL(ctx, *brief.Opening, 2<<20)
	default:
		return "", false, nil
	}
	if err != nil || image == "" {
		slog.Warn("Dream's motion writer could not read the opening picture; it writes from its caption", "media", brief.Opening.ID, "error", err)
		return "", false, nil
	}
	seenBrief := brief
	seenBrief.Seeing = true
	seen := seenBrief.Messages()
	seen[1].Images = []string{image}
	if len(messages) > 2 {
		seen = append(seen, messages[2:]...)
	}
	ctx = radiance.WithBackground(ctx)
	if reply, ok, err := s.Assistant.AskVision(ctx, seen); err != nil || ok {
		return reply, ok, err
	}
	model, ok := s.Assistant.LocalVision(ctx, models, false)
	if !ok {
		return "", false, nil
	}
	reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, model), model, seen, nil, nil)
	if err != nil {
		slog.Warn("Dream's vision writer failed; falling back to text writer", "model", model, "error", err)
		return "", false, nil
	}
	return radiance.WithoutThinking(reply.Content), true, nil
}

const (
	writerTokens      = 1500
	motionTemperature = 0.8
)

// errNoWriter is a writer without a chat model to write with now, since loading one would hold up
// generation.
var errNoWriter = errors.New("no text model can write now")

// write has Dream's writer answer messages in a JSON object, read into T and checked by check
// (radiance.Write). No model is asked where what messages are given to work from, with what the card
// is made from (queue.WithAsked), is something the adults-only check refuses.
func write[T any](ctx context.Context, s *service, a store.Account, models []radiance.Model, messages []radiance.ChatMessage, given []string, check func(*T) string) (T, error) {
	if safety.Refused(append(given, queue.Asked(ctx)...)...) {
		return *new(T), safety.ErrRefused
	}
	return radiance.Write(ctx, messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.writerReply(ctx, a, models, messages)
	}, check)
}

// motionReply answers a video motion call with the configured writer/assistant at motionTemperature
// so H3 structure, physics, and prose stay crisp while Plan and Recent summaries drive variety.
func (s *service) motionReply(ctx context.Context, a store.Account, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	return s.replyWithTemperature(ctx, a, models, messages, motionTemperature)
}

// writerReply answers with writer-model where the account may use it, whether or not anyone is
// here, else the assistant model for now (the away one while nobody is here), else a resident
// Radiance chat model; errNoWriter without any.
func (s *service) writerReply(ctx context.Context, a store.Account, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	return s.replyWithTemperature(ctx, a, models, messages, 1)
}

func (s *service) replyWithTemperature(ctx context.Context, a store.Account, models []radiance.Model, messages []radiance.ChatMessage, temp float64) (string, error) {
	ctx = radiance.WithJob(ctx, "dream")
	ctx = radiance.WithUncensored(s.PreferUncensored(ctx, a), a.Access.Features["uncensoredModels"])
	ctx = radiance.WithTemperature(radiance.WithMaxTokens(radiance.WithBackground(ctx), writerTokens), temp)
	// When unattended and an away model is set, let it write first so Dream saves cloud spend and
	// matches writesRun's local batching; fall back to WriterModel if it fails or is unavailable.
	// The account's uncensored writer goes first too, unless WriterModel is one itself.
	first, away := s.awayWriter(ctx)
	prefers := s.Assistant != nil && s.Assistant.Preferred(ctx).ID != "" && !strings.HasSuffix(s.WriterModel, "-uncensored")
	if away && first != "" || prefers {
		reply, err := s.assistantReply(ctx, models, messages)
		if err == nil {
			return reply, nil
		}
		if !errors.Is(err, errNoWriter) {
			slog.Warn("Dream's first writer failed; trying writer model", "model", first, "error", err)
		}
	}
	if model := s.WriterModel; model != "" && s.Cloud != nil && s.Cloud.Converse != nil &&
		(!strings.HasSuffix(model, "-uncensored") || a.Access.Features["uncensoredModels"]) {
		asked := ctx
		if s.Cloud.Models != nil {
			cloud, err := s.Cloud.Models(ctx)
			if err != nil {
				slog.Warn("Dream's writer could not read the cloud models", "error", err)
			}
			asked = radiance.FitTo(ctx, cloud, model)
		}
		asked, cancel := context.WithTimeout(asked, radiance.CloudWait)
		reply, err := s.Cloud.Converse(asked, model, messages, nil, nil)
		cancel()
		if err == nil {
			return radiance.WithoutThinking(reply.Content), nil
		}
		slog.Warn("Dream's writer model failed; the assistant model writes instead", "model", model, "error", err)
	}
	return s.assistantReply(ctx, models, messages)
}

// assistantReply answers with the cloud assistant model, else a resident Radiance chat model;
// errNoWriter without either.
func (s *service) assistantReply(ctx context.Context, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	ctx = radiance.WithBackground(ctx)
	if model, _ := s.Assistant.For(ctx); radiance.CloudModel(model) {
		if reply, ok, err := s.Assistant.AskCloud(radiance.Fit(ctx, radiance.Model{ID: model}), messages); err != nil || ok {
			return reply, err
		}
	}
	model, ok := s.Assistant.Local(ctx, models, "", false)
	if !ok {
		return "", errNoWriter
	}
	reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, model), model, messages, nil, nil)
	return radiance.WithoutThinking(reply.Content), err
}

// column reads one text column.
func column(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]string, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (string, error) {
		var value string
		return value, rows.Scan(&value)
	})
}

// distinct keeps up to limit non-empty values, each once and none of skip, ignoring case and punctuation.
func distinct(values, skip []string, limit int) []string {
	seen := map[string]bool{}
	for _, value := range skip {
		seen[normalised(value)] = true
	}
	var out []string
	for _, value := range values {
		key := normalised(value)
		if key != "" && !seen[key] && len(out) < limit {
			seen[key] = true
			out = append(out, strings.TrimSpace(value))
		}
	}
	return out
}

// normalised is text's letters and digits in lower case, its words one space apart.
func normalised(text string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }), " ")
}

// loraIDs combines offered and loaded LoRA IDs into one slice.
func loraIDs(offered []lora, loaded []string) []string {
	out := make([]string, 0, len(offered)+len(loaded))
	for _, l := range offered {
		out = append(out, l.Name)
	}
	return append(out, loaded...)
}

// loraSummary builds the concise LoRA brief passed to Dream writers: name, description, role,
// slider poles or trigger words, and any prompting guidance from the LoRA record or guides table.
func loraSummary(id string, known library.LoRAs, guide string) string {
	l := known.Of(id)
	name := known.Name(id)
	head := strings.TrimSpace(name)
	if desc := strings.TrimSpace(l.Description); desc != "" {
		head = strings.TrimSpace(head + ": " + desc)
	}
	var parts []string
	if head != "" {
		parts = append(parts, head)
	}
	if l.Role != "" {
		parts = append(parts, "role: "+string(l.Role))
	}
	if l.SliderPositive != "" || l.SliderNegative != "" {
		var poles []string
		if l.SliderPositive != "" {
			poles = append(poles, `positive "`+l.SliderPositive+`"`)
		}
		if l.SliderNegative != "" {
			poles = append(poles, `negative "`+l.SliderNegative+`"`)
		}
		parts = append(parts, "slider: "+strings.Join(poles, ", "))
	} else {
		var triggers []string
		seen := map[string]bool{}
		for _, t := range l.Triggers() {
			t = strings.TrimSpace(t)
			key := strings.ToLower(t)
			if t != "" && !seen[key] {
				seen[key] = true
				triggers = append(triggers, t)
			}
		}
		if len(triggers) > 0 {
			parts = append(parts, "triggers: "+strings.Join(triggers, ", "))
		}
	}
	var guidance []string
	if g := strings.TrimSpace(l.Guidance); g != "" {
		guidance = append(guidance, g)
	}
	if g := strings.TrimSpace(guide); g != "" && !slices.Contains(guidance, g) {
		guidance = append(guidance, g)
	}
	if len(guidance) > 0 {
		parts = append(parts, "prompting guide: "+strings.Join(guidance, " "))
	}
	return radiance.Line(strings.Join(parts, "; "), loraCharacters)
}

// readLoRAAbout reads full LoRA metadata and any matching kind='guides' record for each LoRA ID.
func readLoRAAbout(ctx context.Context, tx *sql.Tx, a store.Account, known library.LoRAs, ids []string) (map[string]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	if known == nil {
		var err error
		if known, err = library.ReadLoRAs(ctx, tx); err != nil {
			return nil, err
		}
	}
	about := make(map[string]string, len(ids))
	for _, id := range ids {
		if id == "" {
			continue
		}
		if _, done := about[id]; done {
			continue
		}
		guide, err := library.GuideText(ctx, tx, a, id)
		if err != nil {
			return nil, err
		}
		about[id] = loraSummary(id, known, guide)
	}
	return about, nil
}

// hydrateLoRAAbout fills any missing LoRA descriptions and prompting guides from the Store,
// preserving entries already in existing and tolerating stores without Library tables.
func (s *service) hydrateLoRAAbout(ctx context.Context, a store.Account, known library.LoRAs, ids []string, existing map[string]string) (library.LoRAs, map[string]string) {
	about := maps.Clone(existing)
	if about == nil {
		about = map[string]string{}
	}
	var missing []string
	for _, id := range ids {
		if id != "" && about[id] == "" && !slices.Contains(missing, id) {
			missing = append(missing, id)
		}
	}
	if s.Store != nil && (len(missing) > 0 || known == nil) {
		if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			var err error
			if known == nil {
				if known, err = library.ReadLoRAs(ctx, tx); err != nil {
					return err
				}
			}
			loaded, err := readLoRAAbout(ctx, tx, a, known, missing)
			if err != nil {
				return err
			}
			maps.Copy(about, loaded)
			return nil
		}); err != nil {
			slog.Warn("Dream's writer could not read LoRA details from Library", "error", err)
			for _, id := range missing {
				if _, ok := known[id]; ok {
					about[id] = loraSummary(id, known, "")
				}
			}
		}
	} else {
		for _, id := range missing {
			if _, ok := known[id]; ok {
				about[id] = loraSummary(id, known, "")
			}
		}
	}
	return known, about
}
