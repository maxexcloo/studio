package target

// Template is what a template asks of its writer. Change says it changes a picture there is, and Adapt that its
// instruction is a direction rather than a script.
type Template struct {
	Instruction   string
	Change, Adapt bool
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
