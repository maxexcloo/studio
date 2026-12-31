package conversing

import (
	"testing"
)

// Only a reply claiming media no tool made goes back to make it; a plain answer opening "Here are" stands.
func TestClaimsResultsOnlyForMedia(t *testing.T) {
	t.Parallel()
	for reply, claims := range map[string]bool{
		"Here are 20 all-new ones.":                                     true,
		"Here’s your image of the harbour.":                             true,
		"I've queued four more.":                                        true,
		"Here's a breakdown of the differences between the two styles.": false,
		"Here are a few ideas for your next prompt:":                    false,
		"Here are 3 tips for sharper hands.":                            false,
	} {
		if ClaimsResults(reply) != claims {
			t.Errorf("%q claims results: want %v", reply, claims)
		}
	}
}
