package wording

import (
	"slices"
	"testing"
)

// What texts share is found from the texts, in phrases as long as they go on. Words that carry no idea, and
// those asked for, are shared on purpose.
func TestSharedIsWhatEnoughOthersSay(t *testing.T) {
	t.Parallel()
	const boats = "Boats rest at low tide in soft natural window light."
	light := []string{"A cook ladles broth, soft natural window light on steel.", "Two chess players frown in soft natural window light."}
	for name, c := range map[string]struct {
		text   string
		others []string
		asked  string
		want   []string
	}{
		"in enough of them":   {boats, light, "", []string{"soft natural window light"}},
		"in one of them only": {boats, []string{light[0], "Two chess players frown."}, "", nil},
		"twice in one":        {boats, []string{light[0] + " Soft natural window light.", "Two chess players frown."}, "", nil},
		"as asked":            {boats, light, "Everything in soft natural window light", nil},
		"small words":         {"A dog sits at the gate of it.", []string{"Rain is at the gate of it.", "Bikes lean at the gate of it."}, "", nil},
		"two apart": {"Worn oak boards creak under soft grey light.", []string{"Worn oak boards, then soft grey light.", "Soft grey light on worn oak boards."}, "",
			[]string{"worn oak boards", "soft grey light"}},
		"too few to share with": {boats, light[:1], "", nil},
	} {
		if got := Shared(c.text, c.others, c.asked, 2); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestOpeningIsTheFirstSentence(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]string{
		"A tall man waits. Rain falls.":               "A tall man waits. ",
		"A 1.5 metre gate hangs open. Rain falls.":    "A 1.5 metre gate hangs open. ",
		"She says \"Wait!\" at the door. Rain falls.": "She says \"Wait!\" ",
		"A tall man waits, rain on his coat":          "A tall man waits, rain on his coat",
		"A tall man waits.":                           "A tall man waits.",
		"A tall man\nRain falls.":                     "A tall man\n",
		"一位高个子男人在等待。雨在下。":                             "一位高个子男人在等待。",
		"": "",
	} {
		first, rest := Opening(text)
		if first != want || first+rest != text {
			t.Errorf("%q opens on %q, then %q", text, first, rest)
		}
	}
}
