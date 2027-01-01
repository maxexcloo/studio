package motion

import (
	"cmp"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
)

// everyClip yields a brief of each kind Studio writes a clip for, with all that kind is ever told at once. What a
// person, the Library or a guide says is a word or so, so what is left is Studio's own.
func everyClip(yield func(name string, b Brief)) {
	flags := []bool{false, true}
	still, clip := &items.Media{Kind: "image"}, &items.Media{Kind: "video"}
	x := []string{"x"}
	// approach stands in for what Dream says of a model liked less.
	approach := strings.Repeat("less ", 25)
	for name, kinds := range map[string][]Brief{
		"Dream": {
			{Concept: "x", Fresh: true, Context: "x", ChatLed: true, LoRAs: x, OfferedLoRAs: x, Strengths: "x", Approach: approach, Taste: x},
			{Concept: "x", Fresh: true, Context: "x", LoRAs: x, LeadLoRAs: x, OfferedLoRAs: x, Strengths: "x", Approach: approach, Taste: x},
			{Concept: "x", Fresh: true, Context: "x", ChatLed: true, LoRAs: x, OfferedLoRAs: x, Strengths: "x", Approach: approach, Taste: x, Opening: still},
			{Concept: "x", Fresh: true, Context: "x", LoRAs: x, LeadLoRAs: x, OfferedLoRAs: x, Strengths: "x", Approach: approach, Taste: x, Opening: still},
			{Concept: "x", Fresh: true, Context: "x", ChatLed: true, LoRAs: x, OfferedLoRAs: x, Strengths: "x", Approach: approach, Taste: x, Opening: clip},
			{Concept: "x", Fresh: true, Context: "x", LoRAs: x, LeadLoRAs: x, OfferedLoRAs: x, Strengths: "x", Approach: approach, Taste: x, Opening: clip},
		},
		"Animate, an idea": {
			{Concept: "x", Fresh: true, Context: "x", LoRAs: x, Strengths: "x", Taste: x, Recent: x, Opening: still},
			{Concept: "x", Fresh: true, Context: "x", LoRAs: x, Strengths: "x", Taste: x, Recent: x, Opening: clip},
		},
		"Animate, in the person's words": {
			{Directed: true, Theme: Directed("x"), Fresh: true, Context: "x", LoRAs: x, Strengths: "x", Taste: x, Opening: still},
			{Directed: true, Theme: Directed("x"), Fresh: true, Context: "x", LoRAs: x, Strengths: "x", Taste: x, Opening: clip},
		},
		"a storyboard's shot": {{Directed: true, Theme: Directed("x"), OneTake: true, Context: "x", Taste: x, Opening: still}},
		"a long clip's part": {
			{Theme: Part{At: 1, Of: 3, Whole: "x"}.theme(), Scene: "x", Opening: clip},
			{Theme: Part{At: 1, Of: 2, Whole: "x"}.theme(), Scene: "x", Opening: clip, Closing: still},
			{Theme: Part{Of: 2, Whole: "x"}.theme(), Scene: "x"},
		},
	} {
		for _, kind := range kinds {
			for _, prompting := range []models.Prompting{{}, sectioned} {
				for _, audio := range flags {
					for _, seconds := range []float64{4, 8, 12, 30} {
						for _, guided := range flags {
							for _, seeing := range flags {
								for _, decided := range []Parts{{}, {Speech: true}, {Speech: true, Silent: true}} {
									for _, talk := range flags {
										b := kind
										b.Model, b.Prompting, b.Audio, b.Seconds, b.Never, b.Explicit = "M", prompting, audio, seconds, x, true
										b.Theme, b.Decided, b.Talk = cmp.Or(b.Theme, "x"), decided, talk
										if b.Seeing = seeing && b.Opening != nil; b.Seeing && b.Closing != nil {
											b.SeeingEnd = true
										}
										if name != "a storyboard's shot" && name != "a long clip's part" {
											b.Modifiers = x
										}
										if guided {
											b.Guides = x
										}
										yield(fmt.Sprintf("%s (opening %v, closing %v, seen %v, sections %v, sound %v, %g s, guide %v, speech %+v, talk %v)",
											name, b.Opening != nil, b.Closing != nil, b.Seeing, Structured(prompting), audio, seconds, guided, decided, talk), b)
									}
								}
							}
						}
					}
				}
			}
		}
	}
}

// own counts the words of a brief's instruction that are Studio's own, without its guide.
func own(b Brief) int {
	count := 0
	for _, word := range strings.Fields(strings.TrimSuffix(b.Instruction(), b.guide())) {
		if strings.Trim(word, ".") != "x" && word != "-" {
			count++
		}
	}
	return count
}

// Rules added to a long instruction are lost, so one is added only where another goes. Beside sections no guide
// explains, as with Follow Guides off, the instruction says itself how they are written.
func TestTheClipWriterStaysShort(t *testing.T) {
	t.Parallel()
	const most, explained = 1000, 1150
	everyClip(func(name string, b Brief) {
		limit := most
		if Structured(b.Prompting) && len(b.Guides) == 0 {
			limit = explained
		}
		if words := own(b); words > limit {
			t.Errorf("the clip writer's instruction is %d words, more than %d, for %s: say it shorter, or drop another rule", words, limit, name)
		}
	})
}

// A guide says how its model's sections are written, so the writer hears beside it only what Studio checks or has
// decided of the clip, and hears the whole form where there is no guide.
func TestTheGuideSaysHowSectionsAreWritten(t *testing.T) {
	t.Parallel()
	b := Brief{Model: "M", Prompting: sectioned, Audio: true, Seconds: 8, Opening: opens("image"), Guides: []string{"Three sections."}}
	kept := []string{"integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:", "N/A", "music is asked for", "[Shot 1]", "<Picture 1>", "any distinctive build that must stay", "first-frame line"}
	form := []string{"{Braces}", "[Shot 2] At ", "(S1) says: <d>", "without dialogue", "strictly increasing"}
	for _, guided := range []bool{true, false} {
		if !guided {
			b.Guides = nil
		}
		got := b.Instruction()
		for _, want := range kept {
			if !strings.Contains(got, want) {
				t.Errorf("guide %v: the writer isn't told %q:\n%s", guided, want, got)
			}
		}
		for _, part := range form {
			if strings.Contains(got, part) == guided {
				t.Errorf("guide %v: %q is said %v:\n%s", guided, part, guided, got)
			}
		}
	}
}
