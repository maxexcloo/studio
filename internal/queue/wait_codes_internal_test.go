package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// The browser acts on a job's WaitCode, which the store reads from the words this package shows.
func TestEveryFixedWaitHasItsCode(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	listed, err := f.q.db.Jobs.CreateJobBatch(t.Context(), []jobs.Job{{AccountID: f.account.ID, Kind: "image", Model: "warm", Request: []byte(`{"prompt":"a gum tree"}`)}}, nil, nil)
	if err != nil || listed[0].WaitCode != "" {
		t.Fatalf("a job that waits for nothing: %+v, %v", listed, err)
	}
	for why, want := range map[string]jobs.WaitCode{
		PausedAfterFailures:        jobs.WaitPaused,
		PreparingPrompt:            jobs.WaitPrompt,
		fleet.WaitingForCard:       jobs.WaitCard,
		WaitingForIdle:             jobs.WaitIdle,
		WaitingForImages:           jobs.WaitImages,
		fleet.WaitingForMemory:     jobs.WaitMemory,
		WaitingForStorage:          jobs.WaitStorage,
		WaitingForWork:             jobs.WaitWork,
		"Waiting for Warm to load": jobs.WaitModel,
		"Loading Warm · 40% Read":  jobs.WaitModel,
	} {
		changed, err := f.q.db.Jobs.SetWaiting(t.Context(), []int64{listed[0].ID}, why)
		if err != nil || len(changed) != 1 || changed[0].Waiting != why || changed[0].WaitCode != want {
			t.Errorf("%q: %+v, %v; want code %q", why, changed, err, want)
		}
	}
}
