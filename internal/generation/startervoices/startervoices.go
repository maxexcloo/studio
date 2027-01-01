// Package startervoices holds the few voices Studio comes with, so cloning works before an account has a
// recording of its own. Each is one sentence read for the CSTR VCTK Corpus (version 0.92) of the University of
// Edinburgh's Centre for Speech Technology Research, by Junichi Yamagishi, Christophe Veaux and Kirsten
// MacDonald, under CC BY 4.0: https://datashare.ed.ac.uk/handle/10283/3443. Studio only made each an MP3.
// A model may refuse references over 10 seconds together, which its card does not say, so each runs under 8.
// NOTICE, the README and About credit it. Its readers are anonymous, so each is named for how it sounds, by the
// accent and gender the corpus gives, and never as a person.
package startervoices

import (
	"bytes"
	"embed"
	"io"
	"strings"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

//go:embed clips/*.mp3
var clips embed.FS

// Transcript is what every clip says: the corpus's sentence 005, worded the same for all six readers. A saved
// voice keeps its own words, so one saved from the longer clips Studio first came with still matches.
const Transcript = "She can scoop these things into three red bags, and we will go meet her Wednesday at the train station."

// Voice is a starter: its name, and the reader's number in the corpus.
type Voice struct{ Name, Reader string }

// All are the starters by name.
var All = []Voice{
	{"American Woman", "p294"},
	{"Australian Man", "p326"},
	{"English Man", "p226"},
	{"English Woman", "p225"},
	{"Irish Man", "p245"},
	{"New Zealand Woman", "p335"},
}

// Named reports whether the starter has this name, in any case.
func (v Voice) Named(name string) bool { return strings.EqualFold(v.Name, strings.TrimSpace(name)) }

// Find is the starter of a name.
func Find(name string) (Voice, bool) {
	for _, v := range All {
		if v.Named(name) {
			return v, true
		}
	}
	return Voice{}, false
}

// Open is the starter's clip, and where it came from as its item records it.
func (v Voice) Open() (io.ReadCloser, provenance.Origin) {
	// The clips are built in, and a test opens each.
	clip, _ := clips.ReadFile("clips/" + strings.ReplaceAll(strings.ToLower(v.Name), " ", "-") + ".mp3")
	return io.NopCloser(bytes.NewReader(clip)), provenance.Origin{Kind: "import", Ref: "https://datashare.ed.ac.uk/handle/10283/3443", Detail: "VCTK Corpus, reader " + v.Reader}
}
