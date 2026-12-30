package provider

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestResultRecordsTheServedMemberOnlyWhenItDiffers(t *testing.T) {
	t.Parallel()
	job := jobs.Job{Model: "pool"}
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
