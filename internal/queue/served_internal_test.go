package queue

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestResultRecordsTheServedMemberOnlyWhenItDiffers(t *testing.T) {
	t.Parallel()
	job := store.Job{Model: "pool"}
	for served, want := range map[string]string{"pool-fast": "pool-fast", "pool": "", "": ""} {
		record, err := result(job, map[string]json.RawMessage{}, "image", "image/png", "64x48", 0, nil, served)
		if err != nil {
			t.Fatal(err)
		}
		if record.Settings.Served != want {
			t.Errorf("served %q recorded %q, want %q", served, record.Settings.Served, want)
		}
	}
}

func TestDreamAsksRadianceForLowerPriority(t *testing.T) {
	t.Parallel()
	for origin, want := range map[string]string{"dream": "-1", "": ""} {
		request, err := parameters(store.Job{Model: "m", Origin: origin, Request: []byte(`{"prompt":"x"}`)})
		if err != nil {
			t.Fatal(err)
		}
		if got := string(request["priority"]); got != want {
			t.Errorf("origin %q sent priority %q, want %q", origin, got, want)
		}
	}
}

func TestBatchesSplitAtTheCardLimit(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		n, limit int
		want     []int
	}{{4, 0, []int{4}}, {4, 4, []int{4}}, {4, 1, []int{1, 1, 1, 1}}, {5, 2, []int{2, 2, 1}}} {
		if got := batches(c.n, c.limit); !slices.Equal(got, c.want) {
			t.Errorf("batches(%d, %d) = %v, want %v", c.n, c.limit, got, c.want)
		}
	}
}
