package wire

import (
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestACardsPromptKeepsWhereItBeganAndWhoWroteIt(t *testing.T) {
	t.Parallel()
	source := items.Media{ID: 4, Prompt: "a fern"}
	made := provenance.PromptHistory{{Step: provenance.StepTyped, Prompt: "fern"}, {Step: provenance.StepEnhanced, Model: "helper", Prompt: "a fern"}}
	for name, test := range map[string]struct {
		card   Card
		in     Inputs
		member int
		source items.Media
		made   provenance.PromptHistory
		want   []string
	}{
		"a new idea":        {card: Card{Source: "taste", Prompt: "a reef"}, in: Inputs{Writer: "writer"}, want: []string{"dream writer Coast: a reef"}},
		"an item run again": {card: Card{Source: "revisit", Prompt: "a fern"}, source: source, made: made, want: []string{"typed  : fern", "enhanced helper : a fern"}},
		"a wording of its own": {card: Card{Source: "taste", Prompt: "a reef"}, in: Inputs{Writer: "writer", Prompts: []string{"a reef", "a coral reef"}}, member: 1,
			want: []string{"dream  Coast: a reef", "varied writer : a coral reef"}},
		"a remake left as it was": {card: Card{Source: "remaster", Prompt: "a fern"}, in: Inputs{Unadapted: true}, source: source, made: made,
			want: []string{"typed  : fern", "enhanced helper : a fern", "skipped  Not adapted to the model, as no text model could rewrite it: a fern"}},
		"a clip nobody could script": {card: Card{Source: "taste", Prompt: "a reef"}, in: Inputs{Unscripted: true},
			want: []string{"dream  Coast: a reef", "skipped  Runs its prompt as it is, as no text model could write how it moves: a reef"}},
	} {
		t.Run(name, func(t *testing.T) {
			got := []string{}
			for _, step := range test.card.History(test.in, test.member, test.source, test.made, "Coast", "") {
				got = append(got, fmt.Sprintf("%s %s %s: %s", step.Step, step.Model, step.Detail, step.Prompt))
			}
			if !slices.Equal(got, test.want) {
				t.Errorf("took %q, want %q", got, test.want)
			}
		})
	}
}
