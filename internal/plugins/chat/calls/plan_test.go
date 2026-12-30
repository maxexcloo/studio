package calls

import (
	"testing"
)

// A plan needs two to twelve short steps.
func TestChatPlanSteps(t *testing.T) {
	t.Parallel()
	if got := planned(`{"steps":[{"step":"Write","done":true},{"step":"Queue","done":false}]}`); got["error"] != "" {
		t.Fatal(got)
	}
	if got := planned(`{"steps":[{"step":"Write","done":true}]}`); got["error"] == "" {
		t.Fatal("one step should go back to the model")
	}
}
