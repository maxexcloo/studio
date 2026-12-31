package seeing

import (
	"strings"
	"testing"
)

func TestReviewersReadTheCast(t *testing.T) {
	t.Parallel()
	if got := checkTask("a reef", []string{"Brief: a moonlit reef", "Mara: a sailor"}, false); !strings.Contains(got, "Mara: a sailor") {
		t.Errorf("the reviewer should know the cast:\n%s", got)
	}
}
