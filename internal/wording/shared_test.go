package wording

import (
	"slices"
	"testing"
)

// What a batch shares is found from the batch: runs of words, whole, and openings of one shape though a word in
// them differs. What was asked for is shared on purpose.
func TestStockIsWhatABatchShares(t *testing.T) {
	for name, c := range map[string]struct {
		text    string
		others  []string
		asked   string
		phrases []string
		opening string
	}{
		"a phrase in enough of them": {"Boats rest at low tide in soft natural window light.",
			[]string{"A cook ladles broth, soft natural window light on steel.", "Two chess players frown in soft natural window light."}, "",
			[]string{"soft natural window light"}, ""},
		"in one of them only": {"Boats rest at low tide in soft natural window light.",
			[]string{"A cook ladles broth, soft natural window light on steel.", "Two chess players frown."}, "", nil, ""},
		"as asked": {"Boats rest at low tide in soft natural window light.",
			[]string{"A cook ladles broth, soft natural window light on steel.", "Two chess players frown in soft natural window light."}, "Everything in soft natural window light", nil, ""},
		"one shape of opening": {"A woman in her thirties with short hair laughs at a stall.",
			[]string{"A woman in her forties with grey hair weighs plums.", "A woman in her twenties with red hair runs for a tram."}, "",
			nil, "a woman in her thirties with short hair"},
		"small words": {"A dog sits in front of the gate.",
			[]string{"Rain pools in front of the barn.", "Bikes lean in front of the shop."}, "", nil, ""},
	} {
		phrases, opening := Stock(c.text, c.others, c.asked, 2)
		if !slices.Equal(phrases, c.phrases) || opening != c.opening {
			t.Errorf("%s: %q, opening %q; want %q, opening %q", name, phrases, opening, c.phrases, c.opening)
		}
	}
}

func TestCommonIsWhatEveryTextSaysWhole(t *testing.T) {
	const who = "She is sixty, with grey braids."
	if got := Common([]string{who + " Snow falls.", "In June, wool dries. " + who, who}); got != who {
		t.Errorf("all say %q, want %q", got, who)
	}
	if got := Common([]string{who, "Snow falls."}); got != "" {
		t.Errorf("all say %q, want nothing", got)
	}
}
