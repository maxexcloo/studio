// Package target is what a writer is told of the model it writes for: its prompting guide, what its record says
// it does best, the LoRAs loaded or on offer, and what the template chosen asks for. It is handed the Library's records
// and reads none itself.
package target

import "strings"

// GuideRun is the run a prompt is for, which a guide that covers several kinds is read for. Without a Kind
// a writer is told only the guide.
type GuideRun struct {
	// Kind is "image", "edit" or "video".
	Kind string
	// Opens is a video that starts from a picture, and Ends one that also ends on one.
	Opens, Ends bool
	// Words is a video known to be given nothing but its prompt. Without it, and with no picture named, a writer
	// is told only that it makes a clip, as one it isn't told of may still be given.
	Words bool
}

// makes says what the run makes, or is "" where it isn't known.
func (r GuideRun) makes() string {
	switch {
	case r.Kind == "image":
		return "a new picture"
	case r.Kind == "edit":
		return "an edit of a picture it is given"
	case r.Kind == "video" && r.Opens && r.Ends:
		return "a clip that opens on one picture and ends on another"
	case r.Kind == "video" && r.Opens:
		return "a clip that opens on a picture"
	case r.Kind == "video" && r.Ends:
		return "a clip that ends on a picture"
	case r.Kind == "video" && r.Words:
		return "a clip from words alone"
	case r.Kind == "video":
		return "a clip"
	}
	return ""
}

// Guide is a generation model's prompting guide, or its family's, or "" without one.
func Guide(model string, guides []string) string {
	if len(guides) == 0 {
		return ""
	}
	return "Prompting guide for " + model + ", which decides the prompt's length, format and conventions. Follow what it says, in words of your own but for the labels it requires:\n" + strings.Join(guides, "\n")
}

// GuideIn is Guide, whole and as its writer left it, and what the run makes, so a guide that covers several
// kinds is followed for this one.
func GuideIn(model string, guides []string, run GuideRun) string {
	guide, makes := Guide(model, guides), run.makes()
	if guide == "" || makes == "" {
		return guide
	}
	return guide + "\nThis prompt is for " + makes + ": where the guide has rules or examples for another kind of run, they don't apply."
}
