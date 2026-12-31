package quality

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestABriefTellsItsCastAndKeepsNoCopy(t *testing.T) {
	t.Parallel()
	b := wire.Brief{Description: "a moonlit reef", Cast: []string{"Mara: a sailor"}}
	if got := b.Lines(); !slices.Contains(got, "Mara: a sailor") {
		t.Errorf("the reviewer should be told the cast: %q", got)
	}
	if raw, _ := json.Marshal(b); strings.Contains(string(raw), "Mara") {
		t.Errorf("a brief should keep no copy of its cast: %s", raw)
	}
}
