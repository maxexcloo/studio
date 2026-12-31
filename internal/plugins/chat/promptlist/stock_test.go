package promptlist

import (
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

// Wording is stock once a third of a call would share it, three prompts at least, unless the person asked for
// it, Taste always wants it, or the prompts are to be alike.
func TestStockIsWhatNobodyAskedFor(t *testing.T) {
	t.Parallel()
	const says = " in soft natural window light."
	others := []string{"A cook ladles broth" + says, "Two chess players frown" + says}
	for name, c := range map[string]struct {
		check   Check
		variety string
		total   int
		alike   bool
	}{
		"a third of nine":           {Check{}, "", 9, true},
		"less of twelve":            {Check{}, "", 12, false},
		"asked for":                 {Check{Said: []string{"All in soft natural window light"}}, "", 9, false},
		"always wanted":             {Check{Always: "soft natural window light"}, "", 9, false},
		"the same people":           {Check{Same: true}, "", 9, false},
		"the same prompt on demand": {Check{Repeat: true}, "", 9, false},
		"low variety":               {Check{}, "low", 9, false},
	} {
		if stock, alike := c.check.Stock(wire.Conversation{Variety: c.variety}, "Boats rest"+says, others, c.total); alike != c.alike {
			t.Errorf("%s: %t with %+v, want %t", name, alike, stock, c.alike)
		}
	}
}
