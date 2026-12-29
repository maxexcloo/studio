package queue

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// sizingCase is a size the server and the composer must both make. Op is fit (an aspect at about
// Pixels), draft (in an aspect, else the model's own shape), least (a size held to the model's fewest
// pixels) or custom (a typed size, snapped to the model's multiple and held to its limits).
type sizingCase struct {
	Op     string       `json:"op"`
	Caps   Capabilities `json:"caps"`
	Aspect string       `json:"aspect"`
	Pixels int          `json:"pixels"`
	Size   string       `json:"size"`
	Want   string       `json:"want"`
}

func (c sizingCase) made() string {
	ratio, _ := Ratio(c.Aspect)
	switch c.Op {
	case "fit":
		return c.Caps.Fit(ratio, c.Pixels)
	case "draft":
		return c.Caps.Draft(ratio)
	case "least":
		return c.Caps.lifted(c.Size)
	case "custom":
		m := float64(c.Caps.multiple())
		snap := func(side int) int { return int(math.Round(float64(side)/m) * m) }
		w, h := radiance.Size(c.Size)
		return c.Caps.fitted(snap(w), snap(h))
	}
	return "unknown op " + c.Op
}

// The composer sizes a picture as the server does: profile.test.ts reads the same cases.
func TestSizingMatchesTheComposers(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile("testdata/sizing_golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []sizingCase
	if err := json.Unmarshal(raw, &cases); err != nil || len(cases) == 0 {
		t.Fatalf("%d cases: %v", len(cases), err)
	}
	for i, c := range cases {
		t.Run(fmt.Sprintf("%d %s %s%s", i, c.Op, c.Aspect, c.Size), func(t *testing.T) {
			got := c.made()
			if got != c.Want {
				t.Errorf("%+v made %s", c, got)
			}
			w, h := radiance.Size(got)
			if most := c.Caps.MaxPixels; c.Op != "least" && most > 0 && w*h > most {
				t.Errorf("%s is over the %d pixels the model makes", got, most)
			}
		})
	}
}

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
		WaitingForCard:             store.WaitCard,
		WaitingForIdle:             store.WaitIdle,
		WaitingForImages:           store.WaitImages,
		WaitingForMemory:           store.WaitMemory,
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
