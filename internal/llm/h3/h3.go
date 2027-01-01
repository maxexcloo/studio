// Package h3 is Studio's one adapter for prompts written in sections, as MiniMax's H3 models take
// them. A model's Library guide says which Format it takes (models.Prompting); nothing else looks at
// the model, and everything that reads, joins or shows such a prompt does it here, screens included.
package h3

import (
	"cmp"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Format is how a model takes its prompts, as its Library guide says.
type Format string

const (
	// Prose is a plain description, which every model nothing is said of takes.
	Prose Format = "prose"
	// Sections is a timeline of numbered shots, then sections for its sound and music.
	Sections Format = "sections"
)

// Choices lists every Format a guide may state.
func (Format) Choices() []Format { return []Format{Prose, Sections} }

// Known reports whether Studio writes the format; a guide may leave it out.
func (f Format) Known() bool { return f == "" || slices.Contains(f.Choices(), f) }

// FirstFrame is the line MiniMax's guide leads a first-frame (I2VA) prompt with.
const FirstFrame = "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced."

// The labels of the sections, in the order a prompt holds them.
const (
	Description = "integrated_multimodal_description:"
	Soundscape  = "overall_soundscape:"
	Music       = "non_diegetic_music:"
)

// Labels lists the sections' labels in order.
var Labels = []string{Description, Soundscape, Music}

// loose is a section's label at the start of a line as a writer may dress it: in bold, as a heading or code, in
// another case or with spaces.
var loose = regexp.MustCompile("(?im)^[ \\t]*(?:#+[ \\t]*)?[*`]*(integrated[_ ]multimodal[_ ]description|overall[_ ]soundscape|non[_-]diegetic[_ ]music)[*`]*[ \\t]*:[*`]*")

// label is the label name stands for, however it is dressed, or "".
func label(name string) string {
	dressed := loose.FindStringSubmatch(strings.TrimRight(name, ": ") + ":")
	if dressed == nil {
		return ""
	}
	return strings.NewReplacer(" ", "_", "-", "_").Replace(strings.ToLower(dressed[1])) + ":"
}

// Sectioned is a prompt with each section's label as H3 takes it. One it lacks is taken from fields, where its
// writer gave it under its own name beside the prompt, and goes ahead of those after it. What neither holds stays
// out.
func Sectioned(prompt string, fields map[string]string) string {
	plain := func(text string) string { return strings.TrimSpace(loose.ReplaceAllStringFunc(text, label)) }
	given := map[string]string{}
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		if l := label(name); l != "" && given[l] == "" {
			given[l] = strings.TrimSpace(strings.TrimPrefix(plain(fields[name]), l))
		}
	}
	prompt = plain(prompt)
	for i, l := range Labels {
		if given[l] == "" || strings.Contains(prompt, l) {
			continue
		}
		at := len(prompt)
		for _, later := range Labels[i+1:] {
			if before := strings.Index(prompt, later); before >= 0 {
				at = min(at, before)
			}
		}
		prompt = strings.TrimSpace(strings.TrimSpace(prompt[:at]) + "\n\n" + l + " " + given[l] + "\n\n" + prompt[at:])
	}
	return prompt
}

// format is what a sectioned prompt adds around its description: section labels, shot markers and cut
// times, speaker IDs and dialogue tags, and a section that says there is nothing in it.
var format = regexp.MustCompile(`(?m)^(?:overall_soundscape|non_diegetic_music):[ \t]*N/A\.?[ \t]*$|^(integrated_multimodal_description|overall_soundscape|non_diegetic_music):|\[Shot \d+\]|\bAt \d\d:\d\d\.\d{3},|\(S\d(?:,S\d)*\)|<d>\s*\[[^\]\n]*\]|</?d>|\[[A-Z][a-z]+\]`)

// marked is any of that format no other prompt has, whole or in part.
var marked = regexp.MustCompile(`(?:integrated_multimodal_description|overall_soundscape|non_diegetic_music):|\[Shot \d+\]|\(S\d(?:,S\d)*\)\s*says:|<d>`)

// Marked reports whether a prompt has any of the format of a sectioned one, which other models would read as
// words.
func Marked(prompt string) bool { return marked.MatchString(prompt) || alignment.MatchString(prompt) }

// alignment is a line Aligned leads a prompt with, whichever pictures it places, with the first of their
// numbers.
var alignment = regexp.MustCompile(`For the target video, at 0\.00 seconds into the target video, <Picture (\d+)> \(from \[Shot 1\]\) is fully referenced\.|` +
	`How the reference pictures align with the target video \x{2014} <?Picture (\d+)[^\n]*?mark of the target video\.`)

// Led reports whether a prompt has a line for its pictures as it was sent, other than the one the motion
// writer leads with.
func Led(prompt string) bool {
	line := alignment.FindString(prompt)
	return line != "" && line != FirstFrame
}

// Descriptive is a prompt without the format Studio and its motion writer add, leaving what it
// describes.
func Descriptive(prompt string) string {
	return format.ReplaceAllString(alignment.ReplaceAllString(prompt, ""), " ")
}

// Described cuts a sectioned prompt into its description, for adding words to, and the
// sound and music sections after it, with the space before them. Any other prompt is all description.
func Described(prompt string) (description, after string) {
	cut := len(prompt)
	for _, label := range []string{Soundscape, Music} {
		if at := strings.Index(prompt, "\n"+label); at >= 0 {
			cut = min(cut, at)
		}
	}
	description = strings.TrimRight(prompt[:cut], "\n")
	if cut == len(prompt) {
		description = prompt
	}
	return description, prompt[len(description):]
}

// gap is the space a marker left before punctuation.
var gap = regexp.MustCompile(`\s+([.,;:!?])`)

// Shown is what a sectioned prompt describes, as one plain line for people to read: its description
// without its markup, sound or music. It is "" for a prompt that already reads as it is written.
func Shown(prompt string) string {
	if !format.MatchString(prompt) && !alignment.MatchString(prompt) {
		return ""
	}
	if _, after, ok := strings.Cut(prompt, Description); ok {
		prompt = after
	}
	prompt, _, _ = strings.Cut(prompt, Soundscape)
	prompt, _, _ = strings.Cut(prompt, Music)
	return Line(prompt)
}

// Line is what a sectioned prompt describes, its sound and music with it, as one plain line that calls its
// pictures by name (Pictures).
func Line(prompt string, names ...string) string {
	text := Pictures(Descriptive(prompt), names...)
	return gap.ReplaceAllString(strings.Join(strings.Fields(text), " "), "$1")
}

// Speaks reports whether a prompt has a spoken line in H3's marks.
func Speaks(prompt string) bool { return strings.Contains(prompt, "<d>") }

// Quoted is a prompt with its spoken lines in quotation marks, as prose gives them.
func Quoted(prompt string) string { return spoken.ReplaceAllString(prompt, `"$1"`) }

var (
	// speech is a speaker's line, with the punctuation after it where there is any.
	speech = regexp.MustCompile(`(?s)\s*(?:\(S\d(?:,S\d)*\)\s*)?\bsays:\s*<d>.*?</d>([.,;:]?)`)
	// spoken is the words of one, without their language, and onward a line its sentence goes on after.
	spoken = regexp.MustCompile(`(?s)<d>\s*(?:\[[^\]\n]*\]\s*)?(.*?)\s*</d>`)
	onward = regexp.MustCompile(`\bspeaks\.([ \t]+\p{Ll})`)
	// pointer is a mention of a picture the clip is made from, with the words that point to it.
	pointer = regexp.MustCompile(`(?i)(?:,?\s*\b(?:and )?end(?:s|ing)? on\b|\s*\b(?:(?:as )?(?:seen|shown) )?(?:directly )?(?:from|into|in|of|on)\b)?(?: (?:the composition|what))?\s*<Picture \d+>(?: shows\b)?`)
)

// Still is what a sectioned prompt describes as a picture can show it: Shown without the words spoken,
// which it would draw as lettering. Any other prompt is as it was.
func Still(prompt string) string {
	silent := speech.ReplaceAllStringFunc(prompt, func(line string) string {
		return " speaks" + cmp.Or(speech.FindStringSubmatch(line)[1], ".")
	})
	return cmp.Or(Shown(onward.ReplaceAllString(silent, "speaks$1")), prompt)
}

// Pictures is a prompt with each picture it numbers called by its name, the first name being Picture 1's,
// for a model that numbers none. One without a name goes, with the words that point to it.
func Pictures(prompt string, names ...string) string {
	return pointer.ReplaceAllStringFunc(prompt, func(mention string) string {
		tag := numbered.FindStringSubmatch(mention)
		if n, err := strconv.Atoi(tag[1]); err == nil && n >= 1 && n <= len(names) {
			return strings.Replace(mention, tag[0], names[n-1], 1)
		}
		return ""
	})
}

// opening is a sectioned prompt up to where its description's own words start.
var opening = regexp.MustCompile(`(?m)^integrated_multimodal_description:(?:\s*\[Shot 1\])?`)

// Lead opens a sectioned prompt's description with words as one sentence, once, leaving every section
// where it was. It reports false for a prompt without sections.
func Lead(prompt, words string) (string, bool) {
	at := opening.FindStringIndex(prompt)
	if at == nil {
		return prompt, false
	}
	sentence := " " + strings.Join(strings.Fields(words), " ")
	if !strings.ContainsAny(sentence[len(sentence)-1:], ".!?") {
		sentence += "."
	}
	if strings.Contains(prompt, sentence) {
		return prompt, true
	}
	return prompt[:at[1]] + sentence + prompt[at[1]:], true
}

// Settle moves what stands ahead of a sectioned prompt's sections, as the composer puts a character's
// appearance there, into its description, which is all the model reads of it. Lines that say how
// pictures join the video stay, and so does a prompt without sections.
func Settle(prompt string) string {
	at := opening.FindStringIndex(prompt)
	if at == nil || at[0] == 0 {
		return prompt
	}
	var kept, moved []string
	for block := range strings.SplitSeq(prompt[:at[0]], "\n\n") {
		switch block = strings.TrimSpace(block); {
		case block == "":
		case strings.Contains(block, "target video"):
			kept = append(kept, block)
		default:
			moved = append(moved, block)
		}
	}
	if len(moved) == 0 {
		return prompt
	}
	prompt = strings.Join(append(kept, prompt[at[0]:]), "\n\n")
	for _, words := range slices.Backward(moved) {
		prompt, _ = Lead(prompt, words)
	}
	return prompt
}

// Append adds a change to a prompt: at the end of a sectioned one's description, ahead of its sound,
// else at its end.
func Append(prompt, change string) string {
	if change = strings.TrimSpace(change); change == "" {
		return prompt
	}
	if at := strings.Index(prompt, "\n"+Soundscape); at >= 0 {
		return strings.TrimRight(prompt[:at], " \t\r\n") + " " + change + "\n" + prompt[at:]
	}
	return prompt + ", " + change
}

// Aligned leads a prompt with the line MiniMax's guide gives for the pictures a clip starts and ends
// on. Radiance numbers a clip's reference pictures first, then its start and end ones, so references
// is how many come before them. The motion writer already leads a first-frame prompt with its line,
// which says it calls the start picture 1 and the end one 2, whatever references the clip was given
// since: those of its description are renumbered with it (renumbered), as are those of a prompt that was
// sent before and still has its line. Any other prompt keeps the numbers its writer gave. The end picture
// is the last shot's, and only the line for both pictures goes without brackets, as the guide has it.
func Aligned(prompt string, start, end bool, references int, seconds float64) string {
	first, last := references+1, "1"
	if shots := shot.FindAllStringSubmatch(alignment.ReplaceAllString(prompt, ""), -1); len(shots) > 0 {
		last = shots[len(shots)-1][1]
	}
	var line string
	switch {
	case start && end:
		line = fmt.Sprintf("How the reference pictures align with the target video \u2014 Picture %d (from Shot 1) aligns with the 0.00-second mark of the target video; Picture %d (from Shot %s) aligns with the %.2f-second mark of the target video.", first, first+1, last, seconds)
	case end:
		line = fmt.Sprintf("How the reference pictures align with the target video \u2014 <Picture %d> (from [Shot %s]) aligns with the %.2f-second mark of the target video.", first, last, seconds)
	case start:
		line = fmt.Sprintf("For the target video, at 0.00 seconds into the target video, <Picture %d> (from [Shot 1]) is fully referenced.", first)
	default:
		return prompt
	}
	// A LoRA's trigger words go ahead of a prompt, which put them before the writer's line.
	at := alignment.FindStringSubmatchIndex(prompt)
	if at == nil {
		return line + "\n\n" + strings.TrimSpace(prompt)
	}
	had := prompt[at[0]:at[1]]
	words, rest := prompt[:at[0]], alignment.ReplaceAllString(prompt[at[1]:], "")
	if words = strings.Trim(words, " ,\n"); words != "" {
		if led, ok := Lead(rest, words); ok {
			rest = led
		} else {
			rest = words + ", " + strings.TrimSpace(rest)
		}
	}
	was, _ := strconv.Atoi(numbered.FindStringSubmatch(had)[1])
	switch starts := !strings.Contains(had, "align") || strings.Contains(had, ";"); {
	case start && starts:
		frames := 1
		if end {
			frames = 2
		}
		rest = renumbered(rest, was, frames, references)
	case end && !start && !starts:
		rest = renumbered(rest, was, 1, references)
	}
	return line + "\n\n" + strings.TrimSpace(rest)
}

var shot = regexp.MustCompile(`\[Shot (\d+)\]`)

var numbered = regexp.MustCompile(`<?Picture (\d+)>?`)

// renumbered is a prompt whose clip's frames are numbered from was, by the numbers Radiance gives them:
// after its references. Those numbered after the frames are references a writer put second.
func renumbered(prompt string, was, frames, references int) string {
	return tagged.ReplaceAllStringFunc(prompt, func(name string) string {
		n, err := strconv.Atoi(tagged.FindStringSubmatch(name)[1])
		switch {
		case err != nil || n < was || n > frames+max(references, was-1):
			return name
		case n < was+frames:
			n += references + 1 - was
		default:
			n -= frames
		}
		return fmt.Sprintf("<Picture %d>", n)
	})
}

var tagged = regexp.MustCompile(`<Picture (\d+)>`)
