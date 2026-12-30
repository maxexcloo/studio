package jobrequest

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestDreamAsksRadianceForLowerPriority(t *testing.T) {
	t.Parallel()
	for origin, want := range map[string]string{"dream": "-1", "": ""} {
		request, err := RadianceParams(jobs.Job{Model: "m", Origin: origin, Request: []byte(`{"prompt":"x"}`)})
		if err != nil {
			t.Fatal(err)
		}
		if got := string(request["priority"]); got != want {
			t.Errorf("origin %q sent priority %q, want %q", origin, got, want)
		}
	}
}
