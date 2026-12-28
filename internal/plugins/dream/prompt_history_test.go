package dream

import (
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestACardsPromptKeepsWhereItBeganAndWhoWroteIt(t *testing.T) {
	t.Parallel()
	source := store.Media{ID: 4, Prompt: "a fern"}
	made := store.PromptHistory{{Step: store.StepTyped, Prompt: "fern"}, {Step: store.StepEnhanced, Model: "helper", Prompt: "a fern"}}
	for name, test := range map[string]struct {
		card   card
		in     inputs
		member int
		source store.Media
		made   store.PromptHistory
		want   []string
	}{
		"a new idea":          {card: card{Source: "taste", Prompt: "a reef"}, in: inputs{Writer: "writer"}, want: []string{"dream writer Coast: a reef"}},
		"a change to an item": {card: card{Source: "change", Prompt: "a fern at dusk"}, in: inputs{Writer: "writer", Change: "Dusk"}, source: source, made: made, want: []string{"typed  : fern", "enhanced helper : a fern", "changed writer Dusk: a fern at dusk"}},
		"an item run again":   {card: card{Source: "revisit", Prompt: "a fern"}, source: source, made: made, want: []string{"typed  : fern", "enhanced helper : a fern"}},
		"a wording of its own": {card: card{Source: "taste", Prompt: "a reef"}, in: inputs{Writer: "writer", Prompts: []string{"a reef", "a coral reef"}}, member: 1,
			want: []string{"dream  Coast: a reef", "varied writer : a coral reef"}},
	} {
		t.Run(name, func(t *testing.T) {
			got := []string{}
			for _, step := range test.card.history(test.in, test.member, test.source, test.made, "Coast", "") {
				got = append(got, fmt.Sprintf("%s %s %s: %s", step.Step, step.Model, step.Detail, step.Prompt))
			}
			if !slices.Equal(got, test.want) {
				t.Errorf("took %q, want %q", got, test.want)
			}
		})
	}
}
