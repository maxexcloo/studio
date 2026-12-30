package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/queue/fleet"
	"github.com/maxexcloo/studio/internal/store"
)

// The browser acts on a job's WaitCode, which the store reads from the words this package shows.
func TestEveryFixedWaitHasItsCode(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	jobs, err := f.q.db.CreateJobBatch(t.Context(), []store.Job{{AccountID: f.account.ID, Kind: "image", Model: "warm", Request: []byte(`{"prompt":"a gum tree"}`)}}, nil, nil)
	if err != nil || jobs[0].WaitCode != "" {
		t.Fatalf("a job that waits for nothing: %+v, %v", jobs, err)
	}
	for why, want := range map[string]store.WaitCode{
		PausedAfterFailures:        store.WaitPaused,
		PreparingPrompt:            store.WaitPrompt,
		fleet.WaitingForCard:       store.WaitCard,
		WaitingForIdle:             store.WaitIdle,
		WaitingForImages:           store.WaitImages,
		fleet.WaitingForMemory:     store.WaitMemory,
		WaitingForStorage:          store.WaitStorage,
		WaitingForWork:             store.WaitWork,
		"Waiting for Warm to load": store.WaitModel,
		"Loading Warm · 40% Read":  store.WaitModel,
	} {
		changed, err := f.q.db.SetWaiting(t.Context(), []int64{jobs[0].ID}, why)
		if err != nil || len(changed) != 1 || changed[0].Waiting != why || changed[0].WaitCode != want {
			t.Errorf("%q: %+v, %v; want code %q", why, changed, err, want)
		}
	}
}
