package quality

import (
	"encoding/json"
	"strings"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestReviewersReadTheCast(t *testing.T) {
	t.Parallel()
	b := wire.Brief{Description: "a moonlit reef", Cast: []string{"Mara: a sailor"}}
	if got := qualityCheck("a reef", "", &b, false); !strings.Contains(got, "Mara: a sailor") {
		t.Errorf("the reviewer should know the cast:\n%s", got)
	}
	if raw, _ := json.Marshal(b); strings.Contains(string(raw), "Mara") {
		t.Errorf("a brief should keep no copy of its cast: %s", raw)
	}
}
