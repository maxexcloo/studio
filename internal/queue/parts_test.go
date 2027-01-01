package queue_test

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// A clip longer than its model makes in one go is made in parts, each with its own prompt and from
// the last frame of the one before, and saved as one video; a run that a restart cut goes on from
// the parts it has.
func TestLongClipIsMadeInParts(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		fleet := &videoFleet{}
		q, a := newVideoQueue(t, fleet)
		if err := q.Store().Models.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"first": json.RawMessage(
			`{"video_generation":true,"video_min_frames":1,"video_max_frames":8,"video_max_long_frames":40,"video_frame_step":1,"video_fps_num":8,"video_fps_den":1}`)}); err != nil {
			t.Fatal(err)
		}
		job := jobs.Job{Kind: "video", Model: "first", Request: []byte(`{"prompt":"a boat leaves, crosses and lands","seconds":2.5,"seed":-1}`)}
		if _, err := q.Admit(t.Context(), a, job); err == nil || !strings.Contains(err.Error(), "up to 1.00 seconds") {
			t.Fatalf("a long clip with nothing to write its parts: %v", err)
		}
		q.SetPrepare(func(_ context.Context, _ accounts.Account, job *jobs.Job, _ map[string]json.RawMessage) error {
			job.InParts = true
			return nil
		})
		q.SetExpand(func(_ context.Context, _ accounts.Account, _ *jobs.Job, params map[string]json.RawMessage) error {
			parts := jobrequest.ClipParts(params)
			for i := range parts {
				parts[i].Prompt = []string{"leaves", "crosses", "lands"}[i]
			}
			jobrequest.SetClipParts(params, parts)
			return nil
		})
		check := func(job jobs.Job, sent ...string) {
			t.Helper()
			done, _ := last(t, q, a, job)
			if done.Status != "done" || len(done.Results) != 1 {
				t.Fatalf("the clip is %s (%q) with %d results", done.Status, done.Error, len(done.Results))
			}
			made, err := q.Store().Items.Media(t.Context(), a.ID, done.Results[0].ID)
			if err != nil {
				t.Fatal(err)
			}
			// The fixture part is 8 frames at 8 a second.
			if made.Prompt != "a boat leaves, crosses and lands" || math.Abs(made.Duration-22.0/8) > 0.05 {
				t.Errorf("made %q of %.2f s", made.Prompt, made.Duration)
			}
			fleet.mu.Lock()
			defer fleet.mu.Unlock()
			if len(fleet.sent) != len(sent) {
				t.Fatalf("sent %d requests, want %d", len(fleet.sent), len(sent))
			}
			for i, request := range fleet.sent {
				if text(request["prompt"]) != sent[i] || request["parts"] != nil || (request["input_reference"] != nil) != (sent[i] != "leaves") {
					t.Errorf("request %d is %s", i, text(request["prompt"]))
				}
				// Parts of a clip with a random seed each have one.
				if got := string(request["seed"]); got != "-1" {
					t.Errorf("the part that %s has seed %s, want it random", sent[i], got)
				}
			}
			if kept, _ := os.ReadDir(filepath.Dir(q.Files().PartsDir(job.ID))); len(kept) != 0 {
				t.Errorf("%d jobs kept their parts", len(kept))
			}
			for deadline := time.Now().Add(5 * time.Second); fleet.deletes < len(sent) && time.Now().Before(deadline); {
				fleet.mu.Unlock()
				time.Sleep(5 * time.Millisecond)
				fleet.mu.Lock()
			}
			if fleet.deletes != len(sent) {
				t.Errorf("%d of %d kept parts were deleted from Radiance", fleet.deletes, len(sent))
			}
			fleet.sent, fleet.deletes = nil, 0
		}
		admitted, err := q.Admit(t.Context(), a, job)
		if err != nil {
			t.Fatal(err)
		}
		check(admitted, "leaves", "crosses", "lands")

		// The next job finds the plan and first part an earlier run left.
		next := admitted.ID + 1
		if err := q.Files().SavePartsPlan(next, []byte(`[{"prompt":"leaves","seconds":1},{"prompt":"crosses","seconds":1},{"prompt":"lands","seconds":0.75}]`)); err != nil {
			t.Fatal(err)
		}
		clip, err := os.Open("../radiancefake/testdata/video.mp4")
		if err != nil {
			t.Fatal(err)
		}
		defer clip.Close()
		if err := q.Files().SavePart(next, 0, "video-first", clip); err != nil {
			t.Fatal(err)
		}
		if admitted, err = q.Admit(t.Context(), a, job); err != nil || admitted.ID != next {
			t.Fatalf("admitted job %d, want %d: %v", admitted.ID, next, err)
		}
		check(admitted, "crosses", "lands")

		// The word check reads every part's prompt together, before any part is sent.
		q.SetExpand(func(_ context.Context, _ accounts.Account, _ *jobs.Job, params map[string]json.RawMessage) error {
			parts := jobrequest.ClipParts(params)
			for i := range parts {
				parts[i].Prompt = []string{"leaves", "a teen crosses", "wearing lingerie"}[i]
			}
			jobrequest.SetClipParts(params, parts)
			return nil
		})
		if admitted, err = q.Admit(t.Context(), a, job); err != nil {
			t.Fatal(err)
		}
		refused, _ := last(t, q, a, admitted)
		fleet.mu.Lock()
		sent := len(fleet.sent)
		fleet.mu.Unlock()
		if refused.Status != "failed" || refused.Error != safety.ErrRefused.Error() || sent != 0 {
			t.Errorf("a refused part: %s (%q) with %d requests sent", refused.Status, refused.Error, sent)
		}

		// Parts nobody could write fail the job, in Studio's own words.
		q.SetExpand(func(context.Context, accounts.Account, *jobs.Job, map[string]json.RawMessage) error { return nil })
		if admitted, err = q.Admit(t.Context(), a, job); err != nil {
			t.Fatal(err)
		}
		if unwritten, _ := last(t, q, a, admitted); unwritten.Status != "failed" || unwritten.Error != jobrequest.ErrUnwrittenParts.Text {
			t.Errorf("unwritten parts: %s (%q)", unwritten.Status, unwritten.Error)
		}
	})
}

// A clip run again with a seed Radiance would round is made, not refused: each part has its own
// seed, exactly held, and the item says the one used.
func TestLongClipWithAGreatSeedSaysTheSeedUsed(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		fleet := &videoFleet{}
		q, a := newVideoQueue(t, fleet)
		if err := q.Store().Models.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"first": json.RawMessage(
			`{"video_generation":true,"video_min_frames":1,"video_max_frames":8,"video_max_long_frames":40,"video_frame_step":1,"video_fps_num":8,"video_fps_den":1}`)}); err != nil {
			t.Fatal(err)
		}
		q.SetPrepare(func(_ context.Context, _ accounts.Account, job *jobs.Job, _ map[string]json.RawMessage) error {
			job.InParts = true
			return nil
		})
		q.SetExpand(func(_ context.Context, _ accounts.Account, _ *jobs.Job, params map[string]json.RawMessage) error {
			parts := jobrequest.ClipParts(params)
			for i := range parts {
				parts[i].Prompt = []string{"leaves", "crosses", "lands"}[i]
			}
			jobrequest.SetClipParts(params, parts)
			return nil
		})
		job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", Request: []byte(`{"prompt":"a boat leaves, crosses and lands","seconds":2.5,"seed":9223372036854775813}`)})
		if err != nil {
			t.Fatal(err)
		}
		done, _ := last(t, q, a, job)
		if done.Status != "done" || len(done.Results) != 1 {
			t.Fatalf("the clip is %s (%q) with %d results", done.Status, done.Error, len(done.Results))
		}
		made, err := q.Store().Items.Media(t.Context(), a.ID, done.Results[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		if made.Settings.Seed == nil || *made.Settings.Seed != 5 {
			t.Errorf("the item's settings are %+v, want seed 5", made.Settings)
		}
		fleet.mu.Lock()
		defer fleet.mu.Unlock()
		var sent []string
		for _, request := range fleet.sent {
			sent = append(sent, string(request["seed"]))
		}
		if !slices.Equal(sent, []string{"5", "6", "7"}) {
			t.Errorf("the parts were sent seeds %v", sent)
		}
	})
}
