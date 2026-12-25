package queue

import (
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Automatic gives a person's few images both cards and runs Dream's work and a large batch on one
// beside text, keeping the resident member while the work waiting finishes before the other loads.
// A chosen Speed or GPU Use overrides it; a video always gets both.
func TestGPUUsePicksAPoolsMember(t *testing.T) {
	t.Parallel()
	q := &Queue{view: &fleetView{
		fleet: radiance.Fleet{Models: []radiance.FleetModel{
			{ID: "krea-1card", TP: 1, State: "cold", LoadSeconds: 15},
			{ID: "krea-fast", TP: 2, State: "cold", LoadSeconds: 15},
		}},
		cards: map[string]radiance.Model{"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1card", "krea-fast"}}},
		at:    time.Now(),
	}, gpuUse: config.GPUAutomatic}
	pick := func(job store.Job, images, waiting int) string {
		t.Helper()
		member, _ := q.member(job, images, waiting, 4)
		return member
	}
	own := store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}
	if got := pick(own, 2, 2); got != "krea-fast" {
		t.Errorf("a person's two images run on %q", got)
	}
	if got := pick(own, 40, 40); got != "krea-1card" {
		t.Errorf("a batch of 40 runs on %q", got)
	}
	if got := pick(store.Job{Kind: "image", Model: "krea", Origin: "dream"}, 1, 1); got != "krea-1card" {
		t.Errorf("Dream's image runs on %q", got)
	}
	// Resident, the one-card member finishes two images before the two-card one would load.
	q.view.fleet.Models[0].State = "resident"
	if got := pick(own, 2, 2); got != "krea-1card" {
		t.Errorf("with the one-card member resident, two images run on %q", got)
	}
	full := own
	full.Speed = store.SpeedFull
	if got := pick(full, 2, 2); got != "krea-fast" {
		t.Errorf("Full Speed runs on %q", got)
	}
	q.gpuUse = config.GPUSideBySide
	if got := pick(store.Job{Kind: "image", Model: "krea"}, 1, 1); got != "krea-1card" {
		t.Errorf("GPU Use Side by Side runs on %q", got)
	}
	if side := q.sideBySide(store.Job{Kind: "video", Model: "krea"}, 1); side {
		t.Error("a video runs side by side")
	}
}
