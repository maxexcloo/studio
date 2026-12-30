package cloud

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// A cloud clip moving to a local model takes its shape alone, as asked for by name where it was; the
// size beside it is Studio's own, and the model's canvas may be smaller or larger.
func TestACloudClipMovesByItsShape(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ kind, give, want string }{
		{"video", `{"aspect_ratio":"16:9","size":"1360x768","resolution":"720p","duration":5}`, `{"seconds":"5","target":{"aspect_ratio":"16:9"}}`},
		{"video", `{"size":"1280x720"}`, `{"target":{"aspect_ratio":"16:9"}}`},
		{"video", `{"prompt":"a gum tree"}`, `{"prompt":"a gum tree"}`},
		{"image", `{"aspect_ratio":"1:1"}`, `{"size":"1024x1024"}`},
		{"image", `{"aspect_ratio":"16:9","size":"1360x768"}`, `{"size":"1360x768"}`},
	} {
		got, err := localRequest(jobs.Job{Kind: c.kind, Request: json.RawMessage(c.give)})
		if err != nil || string(got) != c.want {
			t.Errorf("a cloud %s of %s moved as %s, want %s: %v", c.kind, c.give, got, c.want, err)
		}
	}
}
