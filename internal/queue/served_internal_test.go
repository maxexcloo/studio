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
		var params map[string]string
		if err := json.Unmarshal(record.Params, &params); err != nil {
			t.Fatal(err)
		}
		if params["served"] != want {
			t.Errorf("served %q recorded %q, want %q", served, params["served"], want)
		}
	}
}
