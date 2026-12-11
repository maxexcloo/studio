package queue

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestResultRecordsTheServedMemberOnlyWhenItDiffers(t *testing.T) {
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
