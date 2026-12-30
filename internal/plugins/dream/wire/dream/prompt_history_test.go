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
		"a new idea":          {card: Card{Source: "taste", Prompt: "a reef"}, in: Inputs{Writer: "writer"}, want: []string{"dream writer Coast: a reef"}},
		"a change to an item": {card: Card{Source: "change", Prompt: "a fern at dusk"}, in: Inputs{Writer: "writer", Change: "Dusk"}, source: source, made: made, want: []string{"typed  : fern", "enhanced helper : a fern", "changed writer Dusk: a fern at dusk"}},
		"an item run again":   {card: Card{Source: "revisit", Prompt: "a fern"}, source: source, made: made, want: []string{"typed  : fern", "enhanced helper : a fern"}},
		"a wording of its own": {card: Card{Source: "taste", Prompt: "a reef"}, in: Inputs{Writer: "writer", Prompts: []string{"a reef", "a coral reef"}}, member: 1,
			want: []string{"dream  Coast: a reef", "varied writer : a coral reef"}},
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
