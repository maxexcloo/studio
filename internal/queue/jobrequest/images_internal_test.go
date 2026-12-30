package jobrequest

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// A request's calls count together, a refused one not at all, and a comparison alone.
func TestARequestsCallsCountTogether(t *testing.T) {
	t.Parallel()
	four := []jobs.Job{{Kind: "image", Request: []byte(`{"n":4}`)}}
	sides := []jobs.Job{{Kind: "image", Origin: "compare", Request: []byte(`{"n":1}`)}, {Kind: "image", Origin: "compare", Request: []byte(`{"n":1}`)}}
	ctx := WithRequest(t.Context())
	images := func(want int, jobs []jobs.Job) func() {
		t.Helper()
		got, refused := CountImages(ctx, jobs)
		if got != want {
			t.Fatalf("counted %d images, want %d", got, want)
		}
		return refused
	}
	images(4, four)
	images(8, four)()
	images(8, four)
	images(2, sides)
	ctx = WithTotal(ctx, 40)
	images(40, four)
	ctx = WithRequest(ctx)
	images(4, four)
}
