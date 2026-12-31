// Package writer is the words Library gives text models: what a template asks of whoever writes its prompt, what
// a model's record says the model does best, and what is asked, and how the reply is read, to fill in a LoRA's
// details. Guides, a template's own words and what LoRAs' records say are records, which others read as they are.
// It knows nothing of storage, routes or jobs, and is handed what it needs of them.
package writer

import "github.com/maxexcloo/studio/internal/llm/prompts"

// Template is what a template asks of its writer. Change says it changes a picture there is, and Adapt that its
// instruction is a direction rather than a script.
type Template struct {
	Instruction   string
	Change, Adapt bool
}

// Approach is a template a writer may choose, and what it is in a few words.
type Approach struct{ Name, Is string }

// Choose asks for one of several approaches to a picture, as asks says.
func Choose(asks string, approaches []Approach) string {
	for _, approach := range approaches {
		asks += "\n- " + approach.Name + ": " + approach.Is
	}
	return prompts.Lines(asks, "Only choose; the picture is written of below, and attached where you can see it.",
		prompts.Data("what is written of it"), prompts.JSON(`{"choice": "<the name of the one chosen>"}`))
}

// adapted turns a dynamic template's instruction into a direction the writer finds its own way to
// carry out.
const adapted = " This is a direction, not a script: carry it out with what this picture has."

// keptSubject leads a change template's direction. Many speak of a pose, an outfit or "them", which
// writers add a person for unless told first that the picture's own subject stays; said after the
// direction, or in the system message, it loses to the template's own words. Fixed templates speak of
// them too. Some ask for passers-by, so those may come in.
const keptSubject = "The picture's own subject, person or not, stays its subject, and nobody else comes in unless the direction brings them. The direction: "

// Direction is what a template tells its writer: a fixed one its instruction as written, and a dynamic one a
// direction to adapt (an open one says itself how to). A change template's is led by keptSubject.
func Direction(t Template) string {
	text := t.Instruction
	if t.Change {
		text = keptSubject + text
	}
	if t.Adapt {
		text += adapted
	}
	return text
}

// Shape tells a template's writer the shape the picture is made in, given as 9:16 and as its ratio.
func Shape(aspect string, ratio float64) string {
	way := "square"
	switch {
	case ratio < 1:
		way = "vertical"
	case ratio > 1:
		way = "horizontal"
	}
	return "The result is a " + way + " " + aspect + " picture, whatever shape the current picture or prompt has. Compose for that shape and never call it another."
}
