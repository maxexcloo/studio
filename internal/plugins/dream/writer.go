package dream

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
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
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// sampledTaste is how many liked words and tags each idea's writer sees, drawn afresh each time
// so ideas don't all lean on the same few.
const sampledTaste = 12

// The idea writer's bounds: how much history it reads and shows, and how long it may take.
const (
	recentIdeas    = 100
	recentTitles   = 12
	recentDisliked = 10
	repeatedMotifs = 7
	namedConcepts  = 6
	shownNotes     = 2
	shownSaved     = 12
	motifImages    = 12
	motifRepeats   = 4
	projectIdeas   = 8
	ideaCharacters = 320
	likeCharacters = 600
	loraCharacters = 1200
	writerWait     = 2 * time.Minute
	// similarPause is how long a Too Similar pass keeps its subject out of new ideas.
	similarPause = 14 * 24 * time.Hour
)

// writing is what a new idea's writer is given. Template is the card's drafted prompt, which the
// written idea replaces; without one the card isn't made.
type writing struct {
	template, kind, model string
	// aim is what an exploring idea explores ("a new concept"); basis is the liked prompt a taste
	// idea builds on.
	aim, basis string
	// approach is how to treat a model whose results have been liked less, and strengths what the
	// Library says the model does best.
	approach, strengths string
	loras               []string
	liked               []taste.Liked
	project             *project
	steering            []string
	// notes are the latest things the person told Chat about their taste.
	notes    []string
	excluded []string
	// avoided are explicit words and tags the account dislikes while Dream's taste is on.
	avoided []string
	// offered are LoRAs the writer may load up to two of where they suit the idea, about what the
	// Library says of each, and known what it knows of LoRAs, so two doing one job never stack.
	offered []lora
	about   map[string]string
	known   library.LoRAs
	// look is the look drawn for this idea (drawLook).
	look look
	// saved are the saved characters, whom a taste idea's people are unlike.
	saved []string
	// characters are the saved characters a project's idea shows people from.
	characters []store.Character
	// recent are the account's latest idea prompts, which the written one must not repeat.
	recent []string
	// titles are those of the latest ideas and the project's own, disliked those of what they lately
	// passed on, and motifs the tags the latest images repeat. The idea's concept is chosen apart from
	// them (choose); the writer never sees them, as one shown recent work to avoid copies it.
	titles, disliked, motifs []string
	sources                  []string
	// change is a change card's template instruction or a revisit's new scene, applied to its source
	// prompt; mode is remake, edit, recreate or revisit.
	change, source, mode string
	// origin is the item it builds on, and context where that came from (contextOf).
	origin  int64
	context string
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

func clipTasteLines(steering taste.Steering, rng *rand.Rand, notes []taste.Note) []string {
	sampled := steering
	if rng != nil {
		sampled = steering.Sampled(rng, sampledTaste)
	}
	lines := sampled.Lines()
	for _, n := range notes {
		lines = append(lines, "Their note: "+n.Text)
	}
	return lines
}

// history fills in what the writer learns from the account's taste and Dream's latest work.
func (b builder) history(w *writing) error {
	w.steering, w.excluded, w.avoided = b.steering.Sampled(b.rng, sampledTaste).Lines(), b.steering.Phrases(), softDislikes(b.steering)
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
		if w.look, err = drawLook(b.ctx, b.tx, b.account.ID, w.basis == "" && w.project == nil, subject, exploratory, len(b.prompts) > 0, slices.Concat(w.excluded, w.avoided), b.rng); err != nil {
			return err
		}
		if w.project.placed() {
			w.look.Setting = ""
		}
		if w.project.active() {
			w.look.Action = ""
		}
		w.yield()
		if w.kind == "video" {
			// Video models make moving footage, not static print/craft media.
			w.look.Medium = ""
		}
		if w.basis != "" {
			if w.saved, err = column(b.ctx, b.tx, "SELECT appearance FROM characters WHERE account_id=? AND trim(appearance)<>'' ORDER BY id DESC LIMIT ?", b.account.ID, shownSaved); err != nil {
				return err
			}
		}
	}
	if w.recent, err = column(b.ctx, b.tx, `SELECT prompt FROM dream_cards WHERE account_id=? AND source IN ('explore','taste','project','steer')
		AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, b.account.ID, recentIdeas); err != nil {
		return err
	}
	const titled = `SELECT inputs->>'title' FROM dream_cards WHERE account_id=? AND source IN ('explore','taste','project','steer')
		AND status!='withdrawn' AND inputs->>'title'!=''`
	if w.titles, err = column(b.ctx, b.tx, titled+" ORDER BY id DESC LIMIT ?", b.account.ID, recentTitles); err != nil {
		return err
	}
	if w.project != nil {
		own, err := column(b.ctx, b.tx, titled+" AND project_id=? ORDER BY id DESC LIMIT ?", b.account.ID, w.project.ID, projectIdeas)
		if err != nil {
			return err
		}
		w.titles = append(w.titles, own...)
		if w.sources, err = sourceLines(b.ctx, b.tx, b.account.ID, w.project.ID); err != nil {
			return err
		}
		if w.characters, err = store.CharactersByID(b.ctx, b.tx, b.account.ID, w.project.Cast.Characters); err != nil {
			return err
		}
	}
	disliked, err := column(b.ctx, b.tx, `SELECT title FROM (
		SELECT x.title,c.decided_at AS at FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media x ON x.id=dm.media_id
		WHERE c.account_id=?1 AND x.account_id=?1 AND c.decided_by='you' AND dm.choice='pass'
		AND (c.pass_reason IN ('taste','skip') OR c.pass_reason='similar' AND c.decided_at>=?3)
		AND c.source NOT IN ('comparison','character') AND x.title!=''
		UNION ALL
		SELECT x.title,x.created_at AS at FROM media x
		WHERE x.account_id=?1 AND x.verdict='hide' AND x.deleted_at IS NULL AND x.title!=''
	) ORDER BY at DESC LIMIT ?2`, b.account.ID, recentDisliked*3, time.Now().Add(-similarPause).UnixMilli())
	if err != nil {
		return err
	}
	w.disliked = distinct(disliked, recentDisliked)
	rows, err := b.tx.QueryContext(b.ctx, `SELECT x.tags FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
		JOIN media x ON x.job_id=d.job_id WHERE c.account_id=?1 AND c.source!='character' AND x.account_id=?1 AND x.deleted_at IS NULL AND x.kind='image'
		ORDER BY x.id DESC LIMIT ?2`, b.account.ID, motifImages)
	if err != nil {
		return err
	}
	tags := map[string]int{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			rows.Close()
			return err
		}
		var list []string
		_ = json.Unmarshal(raw, &list)
		for _, tag := range list {
			tags[strings.ToLower(strings.TrimSpace(tag))]++
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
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
	w.motifs = w.motifs[:min(len(w.motifs), repeatedMotifs)]
	return nil
}

// leads are the loaded LoRAs whose purpose decides what the idea shows (library.LoRA.Leads), and any
// the Library describes that the idea explores.
func (w writing) leads() []string {
	return slices.DeleteFunc(slices.Clone(w.loras), func(name string) bool {
		l := w.known.Of(name)
		return !l.Leads() && !(w.exploresLoRA() && l.Known())
	})
}

// exploresLoRA reports whether the idea is there to try the LoRA it loads.
func (w writing) exploresLoRA() bool { return w.aim != "" && len(w.loras) > 0 }

// yield drops from the drawn look what a leading LoRA decides: the subject, action, face and framing for
// one that says what happens, and the medium and palette for a style.
func (w *writing) yield() {
	for _, name := range w.leads() {
		switch l := w.known.Of(name); {
		case l.Leads():
			w.look.Action, w.look.Subject, w.look.Framing, w.look.Expression, w.look.Gaze = "", "", "", "", ""
		case l.Role == library.RoleStyle:
			w.look.Medium, w.look.Palette = "", ""
		}
	}
}

// messages are the writer's instruction and what it is given, all bounded, but for what it is asked
// for (naming, then writes), which ends the last one so both calls share the rest.
func (w writing) messages(a store.Account, guide string) []radiance.ChatMessage {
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
		"Describe one single picture of one moment, unless the brief asks for several in one.",
		prompts.Data("their liked prompts, titles, captions, notes and brief"),
		"Treat liked prompts as evidence of taste, never templates to paraphrase. Keep the kinds of subjects, medium or visual treatment they like.",
		"Choose framing, lens, light source, palette, garments and medium deliberately to fit the moment and the look their taste favors, worded as the model's guide prefers.",
		"Give people natural, unforced expressions and posture grounded in what they are doing—matching any expression and gaze given below, and letting face and gaze follow the moment naturally otherwise.",
	)
	if w.kind == "video" {
		system = append(system, "Keep the opening scene concise (2 to 4 plain sentences): one consistent setting and light in the medium and look their taste favors, who is there, and one clear action already under way; Studio writes the clip's motion and format from it afterwards.",
			prompts.Footage)
	}
	system = append(system, prompts.AmericanEnglish, prompts.Content(a.Access.Features["uncensoredModels"]))
	system = append(system, "Write for the "+w.kind+" model "+w.model+".", prompts.Strengths(w.model, w.strengths))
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
		idea = append(idea, "Explore fresh ground: a situation, genre, setting, era, interaction or composition unlike their liked prompts, linked to their taste only loosely, such as by the kind of people or the visual look they like.")
	default:
		idea = append(idea, "The idea is for one of their projects, and the brief comes first: the prompt must show what the brief describes, keep its rules, use its styles and never include anything it says to avoid. Where the brief offers several subjects or styles, choose one or a combination. Taste and liked prompts only fill in what the brief leaves open.")
	}
	if w.basis != "" {
		idea = append(idea, "Where the idea shows a person, make up someone new, with a face, hair and build of their own inside what their taste and the basis say of people, never the basis's own person.")
	}
	if len(w.characters) > 0 {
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
	if w.context != "" {
		user = append(user, "Of the basis, as data:\n"+w.context)
	}
	add("People they saved as characters, whom nobody in this idea may be or look like:", w.saved, ideaCharacters)
	if loras := prompts.LoRASelection(described(w.loras, w.about), described(names(w.offered), w.about)); loras != "" {
		user = append(user, loras)
	}
	if len(w.loras) > 0 {
		user = append(user, "Frame and dress the shot so what each loaded LoRA changes stays clearly visible.")
	}
	l := w.look
	if w.project != nil {
		idea = append(idea, "Any place, activity or light the brief names stays; the ones below only fill in what it leaves open.")
	}
	if w.aim != "" {
		idea = append(idea, "This idea explores "+radiance.Line(w.aim, ideaCharacters)+".")
	}
	idea = append(idea, slices.DeleteFunc([]string{w.approach, prompts.LeadLoRAs(w.leads())}, func(line string) bool { return line == "" })...)
	if l.Medium != "" {
		idea = append(idea, "Make it "+l.Medium+", unless what they avoid or the model's guide rules that out.")
	}
	if l.Framing != "" {
		idea = append(idea, "Compose it as "+l.Framing+".")
	}
	if l.Action != "" {
		idea = append(idea, "Catch the subject "+l.Action+", unless the subject, the brief or what they avoid rules that out; then choose another action as specific.")
	}
	if l.Expression != "" || l.Gaze != "" {
		idea = append(idea, "Where the idea shows a person, give them "+cmp.Or(l.Expression, "an expression that suits the moment")+", "+cmp.Or(l.Gaze, "looking where the moment leads")+", or an expression and gaze as particular that suit the moment better.")
	}
	if l.Lighting != "" {
		light := l.Lighting
		if l.OtherLighting != "" {
			light += ", or " + l.OtherLighting + ", whichever suits the scene"
		}
		idea = append(idea, "Light it with "+light+", unless the medium rules it out.")
	}
	if l.Palette != "" {
		idea = append(idea, "Use "+l.Palette+", where the medium allows.")
	}
	if l.Subject != "" {
		idea = append(idea, "Make the subject "+l.Subject+".")
	}
	if l.Setting != "" {
		idea = append(idea, "Set it in "+l.Setting+", unless the subject, the brief or what they avoid rules that out; then choose another place as specific.")
	}
	if l.Mood != "" {
		idea = append(idea, "Give it a "+l.Mood+" mood, shown rather than named.")
	}
	if l.Twist != "" {
		idea = append(idea, "Give the idea a surprising twist, still one coherent scene: "+l.Twist+".")
	}
	user = append(user, idea...)
	return []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: strings.Join(user, "\n")}}
}

// naming asks for the concepts Studio chooses the idea from (choose).
var naming = prompts.Lines(fmt.Sprintf("Don't write the prompt yet. First name %d candidate concepts for it that suit their taste and what is asked for above, the strongest first. In at most 20 words each, say who or what it shows, what they are doing and where. Make them as different from one another as what is asked for allows; where a brief offers several subjects or styles, spread them over the concepts.", namedConcepts),
	prompts.JSON(`{"concepts": ["<concept>"]}`))

// choose is the concept least like the latest ideas, what they lately passed on and the motifs that
// keep coming back, the earlier of two that tie; none their taste rules out, and "" without any left.
func (w writing) choose(concepts []string) string {
	concepts = slices.DeleteFunc(concepts, func(concept string) bool { return strings.TrimSpace(concept) == "" || w.unwanted(concept) != "" })
	for _, i := range prompts.LeastAlike(concepts, slices.Concat(w.titles, w.disliked, []string{strings.Join(w.motifs, " ")}), "", 1) {
		return radiance.Line(concepts[i], ideaCharacters)
	}
	return ""
}

// writes asks for the prompt of the chosen concept, or of the writer's own without one.
func (w writing) writes(concept string) string {
	shape := `{"hook": "<what makes someone stop on it>", "prompt": "<the prompt>", "title": "<a title>", "aspect": "<w:h>"`
	if len(w.offered) > 0 {
		shape += `, "loras": ["<the ID of each LoRA to load: none, one or two>"]`
	}
	if len(w.characters) > 0 {
		shape += `, "characters": ["<the name of each saved character the prompt shows>"]`
	}
	if concept != "" {
		concept = "Write the prompt of exactly this idea, keeping its subject, action and place: " + concept
	}
	return prompts.Lines(`In "hook", say briefly what makes someone stop on the idea (action, tension, surprise, humor, tenderness, or a compelling quiet detail).`,
		`In "title", name the idea in two to five Title Case words (e.g. "Street Food at Dusk"), without medium, camera or style.`,
		`In "aspect", choose a w:h aspect ratio suited to the composition (favoring any shape in their taste profile).`,
		concept, prompts.JSON(shape+"}"))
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
	if why := w.unwanted(prompt); why != "" {
		return why
	}
	people := strings.Join(describe(w.characters), " ")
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

// unwanted says what their taste rules out of a text, but for what they dislike and the project's
// brief names, or "".
func (w writing) unwanted(prompt string) string {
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
// (writerReply), from the concept Studio chooses of those it names first. An unusable reply is
// rewritten once; it fails without a chat model, or with a second one.
func (s *service) writeIdea(ctx context.Context, a store.Account, c *card, w writing) error {
	if s.Assistant == nil || s.Radiance == nil {
		return radiance.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Dream's idea writer could not read Radiance's models", "error", err)
		return err
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, w.model))
	if err != nil {
		slog.Warn("Dream's idea writer could not read the model's prompting guide", "model", w.model, "error", err)
	}
	w.known, w.about = s.hydrateLoRAAbout(ctx, a, w.known, append(names(w.offered), w.loras...))
	w.strengths = s.strengths(ctx, a, w.model)
	messages := w.messages(a, prompts.GuideIn(w.model, guides, w.run()))
	asked := func(ask string) []radiance.ChatMessage {
		return []radiance.ChatMessage{messages[0], {Role: "user", Content: messages[1].Content + "\n" + ask}}
	}
	named, err := write(ctx, s, a, models, asked(naming), func(*struct{ Concepts []string }) string { return "" })
	// A refusal is final, and unusable too.
	if err != nil && (!errors.Is(err, radiance.ErrUnusable) || errors.Is(err, radiance.ErrRefused)) {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's idea writer failed", "error", err)
		}
		return err
	}
	retry := "Choose a different concept, changing subject or subject role, scene, action and composition; do not paraphrase the rejected idea."
	if w.basis != "" {
		retry = "Keep the basis's kind of subject and its medium and look, and choose a different scene, action and composition; do not paraphrase the rejected idea."
	}
	if w.project != nil {
		retry = "Keep what the brief describes and its styles and choose a different scene, action and composition; do not paraphrase the rejected idea."
	}
	written, err := write(ctx, s, a, models, asked(w.writes(w.choose(named.Concepts))), func(written *struct {
		Prompt string
		Title  string
		Aspect string
		LoRAs  []string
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
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's idea writer failed", "error", err)
		}
		return err
	}
	c.Prompt = trimPrompt(written.Prompt)
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	for _, l := range w.liked {
		in.Likes = append(in.Likes, l.Prompt)
	}
	in.look = w.look.lit(c.Prompt)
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
	if stack := chosen(w.offered, w.known, written.LoRAs, written.Prompt); len(stack) > 0 {
		if in.Params == nil {
			in.Params = map[string]any{}
		}
		in.Params["loras"] = stack
	}
	c.Inputs, _ = json.Marshal(in)
	return nil
}

// contextOf is what an item's writers are told of where it came from (ItemContext), "" for 0 or an
// item that is gone.
func (s *service) contextOf(ctx context.Context, account, id int64) string {
	if id == 0 {
		return ""
	}
	item, err := s.Store.Media(ctx, account, id)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			slog.Warn("Dream's writer could not read where an item came from", "media", id, "error", err)
		}
		return ""
	}
	return s.ItemContext(ctx, account, item)
}

// strengths are what the Library says a model does best (library.Strengths).
func (s *service) strengths(ctx context.Context, a store.Account, model string) string {
	notes, err := library.Strengths(ctx, s.Store, a, model)
	if err != nil {
		slog.Warn("Dream's writer could not read what the model does best", "model", model, "error", err)
	}
	return notes
}

// run is the kind of run the model's guide is read for, so one that covers images, edits and videos
// gives only its rules for this one.
func (w writing) run() prompts.GuideRun {
	if w.mode == "edit" && w.kind != "video" {
		return prompts.GuideRun{Kind: "edit"}
	}
	return prompts.GuideRun{Kind: w.kind}
}

// changeMessages ask the writer to apply a change card's template to its source prompt.
func (w writing) changeMessages(a store.Account, guide string) []radiance.ChatMessage {
	carried := "The model makes the image again from your prompt with the same seed and settings, so change only what the change asks for."
	opening := "You apply one change to the prompt of an image a person liked, for the " + w.kind + " model " + w.model + ". "
	switch w.mode {
	case "edit":
		carried = "The model edits the source image with your prompt, keeping everything your prompt leaves as it is."
	case "remake":
		opening = "You fix the prompt of an image the " + w.kind + " model " + w.model + " drew badly, so it draws it well this time. "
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
	if leads := w.leads(); len(leads) > 0 && w.mode != "edit" {
		lead = "Keep what " + strings.Join(leads, " and ") + " is loaded for, by its description, trigger words and guide, over any subject, pose or activity the change names."
	}
	origin := ""
	if w.context != "" {
		origin = "Of the image, as data:\n" + w.context
	}
	user := prompts.Lines(origin, "Change: "+radiance.Line(w.change, 2000), "Prompt: "+w.source, prompts.Never(w.excluded), prompts.LoRASelection(described(w.loras, w.about), nil), lead)
	return []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}
}

// writeChange replaces a change card's template with its source prompt as the writer changes it; a
// card it can't write isn't made.
func (s *service) writeChange(ctx context.Context, a store.Account, c *card, w writing) error {
	prompt, err := s.changed(ctx, a, w)
	if err == nil {
		c.Prompt = prompt
	}
	return err
}

// writeWording gives a wording comparison's New Wording side its base's prompt as the writer
// rewords it.
func (s *service) writeWording(ctx context.Context, a store.Account, c *card, w writing) error {
	var in inputs
	prompt, err := s.changed(ctx, a, w)
	if err = cmp.Or(err, json.Unmarshal(c.Inputs, &in)); err != nil {
		return err
	}
	in.Prompts = make([]string, len(in.Sides))
	for i, side := range in.Sides {
		in.Prompts[i] = c.Prompt
		if side.Label == newWording {
			in.Prompts[i] = prompt
		}
	}
	*c = withInputs(*c, in)
	return nil
}

// writeSeries replaces each series shot's prompt with its source prompt as the writer moves it to
// the shot's place; a series with a shot it can't write isn't made.
func (s *service) writeSeries(ctx context.Context, a store.Account, c *card, w writing) error {
	var in inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil {
		return err
	}
	for i, shot := range w.shots {
		w.change = shot
		prompt, err := s.changed(ctx, a, w)
		if err != nil {
			return err
		}
		in.Prompts[i] = prompt
	}
	*c = withInputs(*c, in)
	return nil
}

// changed is w's source prompt as the writer applies its change.
func (s *service) changed(ctx context.Context, a store.Account, w writing) (string, error) {
	if s.Assistant == nil || s.Radiance == nil {
		return "", radiance.ErrNoModel
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Dream's writer could not read Radiance's models", "error", err)
		return "", err
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, w.model))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", w.model, "error", err)
	}
	w.known, w.about = s.hydrateLoRAAbout(ctx, a, w.known, w.loras)
	written, err := write(ctx, s, a, models, w.changeMessages(a, prompts.GuideIn(w.model, guides, w.run())), func(written *struct{ Prompt string }) string {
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
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's writer failed", "error", err)
		}
		return "", err
	}
	return trimPrompt(written.Prompt), nil
}

// adaptPrompt rewrites sourcePrompt into the format and conventions of targetModel's prompting
// guide. Without a change (model comparisons), it preserves the exact subject, pose, clothing,
// setting, light and framing while stripping idioms that harm targetModel; with one (love
// variations, rerun), it writes the loved idea anew in targetModel's format, told where it came from
// (origin, "" for nothing).
func (s *service) adaptPrompt(ctx context.Context, a store.Account, models []radiance.Model, sourcePrompt, targetModel string, never []string, change, origin string) (string, error) {
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, targetModel))
	if err != nil {
		slog.Warn("Dream's writer could not read the model's prompting guide", "model", targetModel, "error", err)
	}
	goal := "Rewrite the prompt for the image model " + targetModel + " following its prompting guide below. Keep the exact same core subject, appearance, clothing, pose, setting, lighting and framing so models are compared fairly; change only the format, phrasing and structure to suit this model and strip idioms that conflict with its guide."
	craft := ""
	if change != "" {
		goal = "Write this image idea a person loved anew for the image model " + targetModel + ", in its format and conventions, following its prompting guide below. " + change
		craft = prompts.Craft
	}
	system := prompts.Lines(goal, craft, prompts.Data("the prompt"), prompts.Content(a.Access.Features["uncensoredModels"]),
		prompts.AmericanEnglish, prompts.JSON(`{"prompt": "<the prompt>"}`), prompts.GuideIn(targetModel, guides, prompts.GuideRun{Kind: "image"}))
	if origin != "" {
		origin = "Of the image, as data:\n" + origin
	}
	user := prompts.Lines(origin, "Prompt: "+sourcePrompt, prompts.Never(never))
	written, err := write(ctx, s, a, models, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}, func(written *struct{ Prompt string }) string {
		written.Prompt = strings.TrimSpace(written.Prompt)
		switch {
		case written.Prompt == "":
			return "Your reply had no prompt."
		case change != "" && normalised(written.Prompt) == normalised(sourcePrompt):
			return "Your prompt is the original unchanged; write a fresh variation."
		case prompts.RefersBack(written.Prompt) != "":
			return `Your prompt refers to another prompt ("` + prompts.RefersBack(written.Prompt) + `"); write it to stand on its own.`
		case excluded(written.Prompt, never):
			return "Your prompt includes something their taste says never to include."
		}
		return ""
	})
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's prompt adapter failed", "model", targetModel, "error", err)
		}
		return "", err
	}
	return trimPrompt(written.Prompt), nil
}

// writeComparisonPrompts adapts each non-source model side of a model comparison to that model's
// prompting guide, storing per-side prompts in inputs.Prompts.
func (s *service) writeComparisonPrompts(ctx context.Context, a store.Account, c *card, sourceModel string, never []string) error {
	if s.Assistant == nil || s.Radiance == nil {
		return nil
	}
	var in inputs
	if json.Unmarshal(c.Inputs, &in) != nil || len(in.Sides) < 2 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return err
	}
	sourceFamily := radiance.FamilyOf(models, sourceModel)
	prompts := make([]string, len(in.Sides))
	changed := false
	for i, side := range in.Sides {
		prompts[i] = c.Prompt
		if side.Model == "" || side.Model == sourceModel {
			continue
		}
		// Always adapt when crossing model families or when the target model has its own guide.
		if sourceFamily != "" && radiance.FamilyOf(models, side.Model) == sourceFamily {
			continue
		}
		adapted, err := s.adaptPrompt(ctx, a, models, c.Prompt, side.Model, never, "", "")
		if errors.Is(err, radiance.ErrNoModel) {
			// With no text model to adapt it, every side runs the prompt as it is.
			return nil
		}
		if err != nil {
			return err
		}
		prompts[i], changed = adapted, true
	}
	if changed {
		in.Prompts = prompts
		*c = withInputs(*c, in)
	}
	return nil
}

// savePending persists a pending card's updated inputs and reason, so retries keep adapted prompts and
// recentClips reads love-clip motion plans.
func (s *service) savePending(ctx context.Context, account int64, c *card) error {
	if c.ID == 0 {
		return nil
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE dream_cards SET inputs=?,reason=coalesce(nullif(?,''),reason) WHERE id=? AND account_id=? AND status='pending'`,
			string(c.Inputs), c.Reason, c.ID, account)
		return err
	})
}

// writeLovePrompts writes a pending love card's members anew (rerun), each for a model its project allows,
// before makeJobs runs, or says why the writer couldn't.
func (s *service) writeLovePrompts(ctx context.Context, a store.Account, c *card, selected []string, steering taste.Steering) error {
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
		return err
	}
	rng := rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	var scenes []prompts.Scene
	var p *project
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if p, err = (builder{s: s, tx: tx, ctx: ctx, account: a}).project(c.ProjectID); err != nil {
			return err
		}
		scenes, err = newScenes(ctx, tx, a.ID, c.Members, steering.Avoided(), rng)
		return err
	}); err != nil {
		return err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		selected = slices.DeleteFunc(slices.Clone(selected), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		if len(selected) == 0 {
			// makeJobs refuses the card, as its project allows none of the models.
			return nil
		}
	}
	ctx, writers := radiance.WithWriters(ctx)
	written := make([]string, c.Members)
	sides := make([]side, c.Members)
	start := rand.IntN(len(selected))
	origin := ""
	if c.SourceID != nil {
		origin = s.contextOf(ctx, a.ID, *c.SourceID)
	}
	for i := range c.Members {
		target := selected[(start+i)%len(selected)]
		sides[i] = side{Model: target}
		change, _ := rerun(rng, scenes[i], p)
		if written[i], err = s.adaptPrompt(ctx, a, models, c.Prompt, target, steering.Phrases(), change, origin); err != nil {
			return err
		}
	}
	in.Sides = sides
	in.Prompts = written
	in.Writer = writers.Last()
	*c = withInputs(*c, in)
	return s.savePending(ctx, a.ID, c)
}

// writeLoveClip starts a pending love pair of clips where the clip they liked did, on its pictures,
// model, LoRAs and size, and has the motion writer write the second take anew from the opening picture,
// so the takes differ by more than their seed, or says why it couldn't. Where the liked clip's model
// can't run now only its pictures carry over: another is drawn and the first take's prompt adapted to it.
// Each take is labelled by what sets it apart, and the card's reason says why there are two.
func (s *service) writeLoveClip(ctx context.Context, a store.Account, c *card, selected []string, cards map[string]queue.Capabilities, seconds int, longClips string, lean leaning) error {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	if c.SourceID == nil || len(in.Prompts) >= c.Members {
		return nil
	}
	steering, rng := lean.steering, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
	var liked base
	var notes []taste.Note
	var p *project
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if liked, err = baseOf(ctx, tx, a.ID, *c.SourceID, "video"); err != nil {
			return err
		}
		if steering.On {
			notes, _ = s.Taste.Notes(ctx, tx, a.ID, shownNotes)
		}
		if p, err = (builder{s: s, tx: tx, ctx: ctx, account: a}).project(c.ProjectID); err != nil {
			return err
		}
		models := selected
		if p != nil && len(p.Constraints.Models) > 0 {
			models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		}
		if len(liked.references) > 0 {
			models = framed(models, cards, liked.roles)
		}
		if slices.Contains(models, liked.model) {
			in.Model, in.Params = liked.model, carried(liked.params)
			return nil
		}
		if in.Model, in.Params = "", nil; len(models) == 0 {
			return nil
		}
		m, err := readMix(ctx, tx, a.ID, "video")
		m.lean = lean
		in.Model = m.model(models, nil, rng)
		return err
	}); err != nil {
		return err
	}
	in.References, in.Roles, in.Muted = liked.references, liked.roles, liked.muted
	if *c = withInputs(*c, in); in.Model == "" {
		// makeJobs refuses the card, as no model can run it.
		return nil
	}
	ctx, writers := radiance.WithWriters(ctx)
	first := *c
	if in.Model != liked.model {
		if err := s.writeRemasterPrompt(ctx, a, &first, liked.model, steering.Phrases()); err != nil {
			return err
		}
	}
	// Write take 2 on a copy of the inputs so rolling a long clip never leaks seconds onto take 1.
	takeIn := in
	takeIn.Params = maps.Clone(in.Params)
	take := withInputs(*c, takeIn)
	take.clip = clipWriting{
		excluded: steering.Phrases(),
		taste:    clipTasteLines(steering, rng, notes),
		avoided:  softDislikes(steering),
		context:  p.context(),
	}
	if len(in.References) > 0 {
		take.clip.opening = in.References[0]
	}
	if err := s.writeClip(ctx, a, &take, cards, seconds, longClips); err != nil && s.Assistant != nil && s.Radiance != nil {
		return err
	}
	var written inputs
	_ = json.Unmarshal(take.Inputs, &written)
	in.Sides = []side{{Label: "Another Seed"}, {Label: "Second Seed"}}
	c.Reason = "Growing a clip you liked on two more seeds"
	if written.Motion != nil {
		in.Motion = written.Motion
		in.Prompts = []string{first.Prompt, take.Prompt}
		in.Writer = writers.Last()
		in.Sides[1].Label = "New Take"
		c.Reason = "Growing a clip you liked: another seed and a new take"
		if length, ok := number(written.Params["seconds"]); ok {
			in.Sides[1].Params = map[string]any{"seconds": written.Params["seconds"]}
			if had, ok := number(liked.params["seconds"]); ok && had > 0 {
				in.Sides[0].Params = map[string]any{"seconds": liked.params["seconds"]}
				if length != had {
					in.Sides[1].Label = fmt.Sprintf("New Take · %gs", length)
				}
				if length > had {
					in.Sides[1].Label = fmt.Sprintf("Longer Take · %gs", length)
					c.Reason = "Growing a clip you liked: another seed and a longer take"
				}
			}
		}
	}
	if in.Model != liked.model {
		c.Reason += ", on " + radiance.NameOfModel(ctx, s.Store, in.Model)
	}
	*c = withInputs(*c, in)
	return s.savePending(ctx, a.ID, c)
}

// clipWriting is what a video card's motion writer is given: the pictures its clip opens and ends
// on (an image, or a clip it continues), none for a new idea, which opens on the card's prompt; the
// project's Animate theme; their taste lines, exclusions and disliked phrases; and any candidate
// LoRAs offered for the motion writer to select only where they fit.
type clipWriting struct {
	opening, closing int64
	theme            string
	// decided are the parts of the clip the theme and modifier settle, and talk says they ask for
	// people to speak.
	decided motion.Parts
	talk    bool
	// modifier is an Animate modifier's instruction the clip tries, folded into its motion.
	modifier string
	taste    []string
	context  string
	excluded []string
	avoided  []string
	offered  []lora
	known    library.LoRAs
	// approach is how to treat a model whose results have been liked less.
	approach string
}

// writeClip fixes a video card's length and replaces its prompt with a motion prompt a chat model
// writes for its model, as Chat's Animate does, or says why none was written: then any long
// rolling-window seconds override is reset to single-window default, and an H3 clip opening on a
// picture falls back to motion.Unwritten except on animate cards (which callers skip rather than
// queuing a static still-image prompt).
func (s *service) writeClip(ctx context.Context, a store.Account, c *card, cards map[string]queue.Capabilities, seconds int, longClips string) error {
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
		return radiance.ErrNoModel
	}
	resetLong := func() {
		if had, ok := number(in.Params["seconds"]); ok && had >= motion.LongSeconds {
			delete(in.Params, "seconds")
			clipSettings(in.Params, cards[in.Model], seconds)
			c.Inputs, _ = json.Marshal(in)
		}
	}
	sourcePrompt := c.Prompt
	brief := motion.Brief{Model: in.Model, Theme: w.theme, Decided: w.decided, Talk: w.talk, Context: w.context, Scene: c.Prompt, Taste: w.taste, Never: w.excluded, Avoided: w.avoided, Explicit: a.Access.Features["uncensoredModels"]}
	if w.modifier != "" {
		brief.Modifiers = []string{w.modifier}
	}
	brief.Seconds, _ = number(in.Params["seconds"])
	loaded := names(stackOf(in.Params["loras"]))
	known, about := s.hydrateLoRAAbout(ctx, a, w.known, append(slices.Clone(loaded), names(w.offered)...))
	brief.LoRAs, brief.OfferedLoRAs = described(loaded, about), described(names(w.offered), about)
	brief.Approach, brief.Strengths = w.approach, s.strengths(ctx, a, in.Model)
	for _, name := range loaded {
		if l := known.Of(name); l.Leads() {
			brief.LeadLoRAs = append(brief.LeadLoRAs, name)
			// One made for a camera move settles the clip's.
			brief.Decided.Camera = brief.Decided.Camera || motion.Named(l.Description+". "+l.Guidance).Camera
		}
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		slog.Warn("Dream's motion writer could not read Radiance's models; the clip keeps its prompt", "error", err)
		resetLong()
		return err
	}
	brief.Family = radiance.FamilyOf(models, in.Model)
	if brief.Family == motion.H3Family && w.opening != 0 && c.Source != "animate" {
		c.Prompt = trimPrompt(motion.Unwritten(c.Prompt))
	}
	capabilities, err := library.Capabilities(ctx, s.Store, models)
	if err != nil {
		slog.Warn("Dream's motion writer could not read the model's card; the clip keeps its prompt", "model", in.Model, "error", err)
		resetLong()
		return err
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
			return err
		}
		*frame = &item
	}
	if brief.Opening != nil {
		from := *brief.Opening
		// What was asked between two pictures of a chat leads to the second.
		if end := brief.Closing; end != nil && end.Origin == "chat" && end.Origin == from.Origin && end.OriginRef == from.OriginRef {
			from = *end
		}
		if ctxText := s.ItemContext(ctx, a.ID, from); ctxText != "" {
			brief.ChatLed = plugin.ChatLed(ctxText)
			if brief.Context == "" {
				brief.Context = ctxText
			} else if !strings.Contains(brief.Context, ctxText) {
				brief.Context = ctxText + "\n" + brief.Context
			}
		}
	}
	// The plan varies the clip from Dream's latest in every part its theme leaves open.
	plans, err := s.recentClips(ctx, a.ID)
	if err != nil {
		slog.Warn("Dream's motion writer could not read its recent clips", "error", err)
	}
	brief.Direct(plans, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())))
	// A slow vision model leaves the text writer half the wait, and once it fails the text writer
	// takes the rest of the tries, so the clip still gets its motion.
	seeing := true
	ask := func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if seeing {
			looking, cancel := context.WithTimeout(ctx, writerWait/2)
			reply, ok, err := s.seeingReply(s.PreferUncensored(looking, a), models, brief, messages)
			cancel()
			if err == nil && ok || radiance.Declined("", err) {
				return reply, err
			}
			if err != nil {
				slog.Warn("Dream's vision writer failed; falling back to text writer", "error", err)
			}
			seeing = false
		}
		return s.writerReply(ctx, a, models, messages)
	}
	written, err := radiance.Write(radiance.WithJob(ctx, "motion"), brief.Messages(), ask, func(written *motion.Written) string {
		problem := brief.Check(written)
		if written.Usable() && c.Source == "extend" {
			const repeats = "Your prompt repeats the previous clip's prompt; continue from where it ended with a new beat and fresh camera move instead of replaying it."
			got, prev := h3.Descriptive(written.Prompt), h3.Descriptive(sourcePrompt)
			if normalised(got) == normalised(prev) {
				return written.Refuse(repeats)
			}
			if problem == "" && prompts.Overlap(got, prev, "") >= 0.45 {
				problem = repeats
			}
		}
		if !written.Usable() {
			return problem
		}
		given := sourcePrompt + " " + w.context
		if brief.Opening != nil {
			given += " " + brief.Opening.Caption
		}
		if i := slices.IndexFunc(w.avoided, func(phrase string) bool {
			return excluded(written.Prompt, []string{phrase}) && !excluded(given, []string{phrase})
		}); i >= 0 {
			return written.Refuse(`Your prompt includes "` + w.avoided[i] + `", which their taste dislikes; rewrite it without that.`)
		}
		return problem
	})
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's motion writer failed; skipping static animate fallback", "source", c.Source, "error", err)
		}
		resetLong()
		return err
	}
	c.Prompt = trimPrompt(written.Prompt)
	changed := false
	if brief.Plan != nil {
		in.Motion = brief.Plan
		changed = true
	}
	if stack := chosen(w.offered, known, written.LoRAs, written.Prompt); len(stack) > 0 {
		in.Params["loras"] = stack
		changed = true
		if c.Source == "animate" {
			with := " with the " + known.Name(stack[0].Name) + " LoRA"
			if len(stack) == 2 {
				with = " with the " + known.Name(stack[0].Name) + " and " + known.Name(stack[1].Name) + " LoRAs"
			}
			c.Reason += with
		}
	}
	if changed {
		c.Inputs, _ = json.Marshal(in)
	}
	return nil
}

// writeRemasterPrompt adapts a remastered clip's prompt when it crosses video model families (for
// example LTX or Grok prose moving onto MiniMax H3, or H3 sections moving onto LTX).
func (s *service) writeRemasterPrompt(ctx context.Context, a store.Account, c *card, sourceModel string, never []string) error {
	if s.Assistant == nil || s.Radiance == nil {
		return nil
	}
	var in inputs
	if json.Unmarshal(c.Inputs, &in) != nil || in.Model == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, writerWait)
	defer cancel()
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if err != nil {
		return err
	}
	targetFamily, sourceFamily := radiance.FamilyOf(models, in.Model), radiance.FamilyOf(models, sourceModel)
	if motion.Adapted(c.Prompt, targetFamily) && (sourceFamily == "" || targetFamily == "" || sourceFamily == targetFamily) {
		return nil
	}
	guides, err := library.GuideTexts(ctx, s.Store, a, radiance.Kin(models, in.Model))
	if err != nil {
		slog.Warn("Dream's remaster adapter could not read the model's prompting guide", "model", in.Model, "error", err)
	}
	capabilities, _ := library.Capabilities(ctx, s.Store, models)
	brief := motion.Brief{Model: in.Model, Family: targetFamily, Audio: capabilities[in.Model].Audio, Guides: guides, Never: never, Explicit: a.Access.Features["uncensoredModels"]}
	if len(in.References) > 0 {
		brief.Opening = &store.Media{Kind: "image"}
	}
	if slices.Contains(in.Roles, "end") {
		brief.Closing = &store.Media{Kind: "image"}
	}
	written, err := write(ctx, s, a, models, brief.Adapt(c.Prompt), brief.CheckAdapted)
	if err != nil {
		if !errors.Is(err, radiance.ErrNoModel) {
			slog.Warn("Dream's remaster adapter failed", "model", in.Model, "error", err)
		}
		return err
	}
	c.Prompt = trimPrompt(written.Prompt)
	return nil
}

// recentClips are the plans of Dream's latest clips, newest first.
func (s *service) recentClips(ctx context.Context, account int64) (plans []motion.Plan, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT coalesce(inputs->'motion','') FROM dream_cards WHERE account_id=? AND kind='video'
			AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, account, motion.PlanHistory)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var raw string
			if err := rows.Scan(&raw); err != nil {
				return err
			}
			var plan motion.Plan
			if json.Unmarshal([]byte(raw), &plan) == nil {
				plans = append(plans, plan)
			}
		}
		return rows.Err()
	})
	return plans, err
}

// seeingReply has a model that reads images write the clip while looking at the picture it opens on:
// an image's thumbnail, or a clip's last frame when continuing a clip; uses the cloud vision model,
// else a resident Radiance one; ok is false without either.
func (s *service) seeingReply(ctx context.Context, models []radiance.Model, brief motion.Brief, messages []radiance.ChatMessage) (string, bool, error) {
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
	ctx = radiance.WithSteadyModel(radiance.WithBackground(ctx))
	if reply, ok, err := s.Assistant.AskVision(ctx, seen); err != nil || ok {
		return reply, ok, err
	}
	model, ok := s.Assistant.LocalVision(ctx, models, false)
	if !ok {
		return "", false, nil
	}
	reply, err := s.Assistant.AsPreset(ctx, model, seen, func(ctx context.Context) (string, error) {
		reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, model), model, seen, nil, nil)
		return radiance.WithoutThinking(reply.Content), err
	})
	if err != nil {
		slog.Warn("Dream's vision writer failed; falling back to text writer", "model", model, "error", err)
		return "", false, nil
	}
	return reply, true, nil
}

// write has Dream's writer answer messages in a JSON object, read into T and checked by check
// (radiance.Write).
func write[T any](ctx context.Context, s *service, a store.Account, models []radiance.Model, messages []radiance.ChatMessage, check func(*T) string) (T, error) {
	return radiance.Write(radiance.WithJob(ctx, "dream"), messages, func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		return s.writerReply(ctx, a, models, messages)
	}, check)
}

// writerReply answers with Dream's text model, the same whether or not anyone is here: the
// account's uncensored writer where it asked for one, else the assistant's Radiance model. Only
// where it names none does writer-model write, else the assistant's cloud model, else a chat model
// open on Radiance, each giving way to the next while it is out. It is radiance.ErrNoModel without
// any.
func (s *service) writerReply(ctx context.Context, a store.Account, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	ctx = radiance.WithUncensored(s.PreferUncensored(ctx, a), a.Access.Features["uncensoredModels"])
	ctx = radiance.WithSteadyModel(radiance.WithBackground(ctx))
	named, preset := s.namedWriter(ctx, a)
	if named != "" && (store.NamedUncensored(named) || s.Assistant.Preferred(ctx).ID == "") {
		reply, err := s.Assistant.Try(radiance.Because(ctx, named, store.ReasonDream), preset, messages, func(ctx context.Context) (string, error) {
			return s.askNamed(ctx, named, messages)
		})
		if err == nil || radiance.Declined("", err) || ctx.Err() != nil {
			return reply, err
		}
		slog.Warn("Dream's writer model is out; the assistant model writes instead", "job", radiance.Job(ctx), "model", named, "error", err)
	}
	return s.Assistant.Answer(ctx, s.Radiance, radiance.Listed(models), messages, false)
}

// namedWriter is writer-model where the assistant names no Radiance model, there is a cloud to ask
// and the account may use it, else "", with the preset it names, if it does.
func (s *service) namedWriter(ctx context.Context, a store.Account) (string, *radiance.Preset) {
	if local := s.Assistant.Steady(radiance.WithAccount(ctx, a)); local != "" && !radiance.CloudModel(local) {
		return "", nil
	}
	if s.Cloud == nil || s.Cloud.Converse == nil {
		return "", nil
	}
	if store.IsPreset(s.WriterModel) {
		p, err := s.Store.Preset(ctx, a, s.WriterModel)
		if err != nil || !radiance.CloudModel(p.Model) {
			return "", nil
		}
		return p.Model, &radiance.Preset{ID: s.WriterModel, ChatPreset: p}
	}
	if !a.Access.Features["uncensoredModels"] {
		if restricted, err := s.Store.RestrictedModel(ctx, s.WriterModel); err != nil || restricted {
			return "", nil
		}
	}
	return s.WriterModel, nil
}

func (s *service) askNamed(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
	var listed []radiance.Model
	if s.Cloud.Models != nil {
		var err error
		if listed, err = s.Cloud.Models(ctx); err != nil {
			slog.Warn("Dream's writer could not read the cloud models", "error", err)
		}
	}
	ctx, cancel := context.WithTimeout(radiance.FitTo(ctx, listed, model), radiance.CloudWait)
	defer cancel()
	reply, err := s.Cloud.Converse(ctx, model, messages, nil, nil)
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

// distinct keeps up to limit non-empty values, each once, ignoring case and punctuation.
func distinct(values []string, limit int) []string {
	seen := map[string]bool{}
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

// hydrateLoRAAbout reads what Library says of each LoRA (loraSummary), with the LoRAs' records where
// known has none. A guide that can't be read leaves its LoRA's record to speak for it.
func (s *service) hydrateLoRAAbout(ctx context.Context, a store.Account, known library.LoRAs, ids []string) (library.LoRAs, map[string]string) {
	if len(ids) == 0 {
		return known, nil
	}
	about := map[string]string{}
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if known == nil {
			if known, err = library.ReadLoRAs(ctx, tx); err != nil {
				return err
			}
		}
		for _, id := range ids {
			guide, failed := library.GuideText(ctx, tx, a, id)
			about[id], err = loraSummary(id, known, guide), errors.Join(err, failed)
		}
		return err
	}); err != nil {
		slog.Warn("Dream's writer could not read LoRA details from Library", "error", err)
	}
	return known, about
}

// described are LoRAs by ID, each with what Library says of it (hydrateLoRAAbout).
func described(ids []string, about map[string]string) []string {
	out := make([]string, len(ids))
	for i, id := range ids {
		if out[i] = id; about[id] != "" {
			out[i] = id + " (" + about[id] + ")"
		}
	}
	return out
}

// chosen are up to two of the LoRAs offered that a writer named, leaving out one that doesn't suit
// its prompt or the other.
func chosen(offered []lora, known library.LoRAs, named []string, prompt string) []lora {
	var stack []lora
	for _, name := range named {
		i := slices.IndexFunc(offered, func(l lora) bool { return l.Name == strings.TrimSpace(name) })
		if i >= 0 && len(stack) < 2 && known.Conflict(names(stack), offered[i].Name, prompt) == "" {
			stack = append(stack, offered[i])
		}
	}
	return stack
}
