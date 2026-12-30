// Package writer is the words Library gives text models: what a template asks of whoever writes its prompt, what
// a model's record says the model does best, and what is asked, and how the reply is read, to fill in a LoRA's
// details. Guides, a template's own words and what LoRAs' records say are records, which others read as they are.
// It knows nothing of storage, routes or jobs, and is handed what it needs of them.
package writer

// Template is what a template asks of its writer. Pick has the writer choose among Approaches, Change
// says it changes a picture there is, and Adapt that its instruction is a direction rather than a script.
type Template struct {
	Instruction         string
	Pick, Change, Adapt bool
	Approaches          []Approach
}

// Approach is another template a writer may choose to carry out.
type Approach struct{ Name, Instruction string }

// adapted turns a dynamic template's instruction into a direction the writer finds its own way to
// carry out.
const adapted = " This is a direction, not a script. Look at the picture and think of three different ways to do it with the people, objects and place you see, and write only the one that suits it best. Keep the others out of the reply."

// keptSubject leads a change template's direction. Most speak of a face, a hand or an outfit, which
// writers add a person for unless told first that the picture's own subject stays; said after the
// direction, or in the system message, it loses to the template's own words. Fixed templates speak of
// them too. Some ask for passers-by, so those may come in.
const keptSubject = "First see who or what the picture shows: that stays its subject, and nobody else comes in except people the direction puts around it. With no person or animal in it, the main thing or place is the subject, so skip what is said of faces, hands and poses. The direction: "

// Direction is what a template tells its writer: a fixed one its instruction as written, a dynamic
// one a direction to adapt (an open one says itself how to), and Pick for Me a few approaches. A change template's is led by
// keptSubject.
func Direction(t Template) string {
	text := t.Instruction
	if t.Pick {
		for _, approach := range t.Approaches {
			text += "\n- " + approach.Name + ": " + approach.Instruction
		}
		text += "\nStart the summary with the chosen approach's name and a colon.\n"
	}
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
