package queue_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A clip between two pictures goes with the line that places both, which its Prompt History's sent
// step holds, a long clip's parts' in turn; the clip itself keeps the prompt as written.
func TestPromptHistoryHoldsThePromptAClipWasSentWith(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		seconds string
		parts   []string
	}{
		"one go":   {"1", nil},
		"in parts": {"1.75", []string{"the lamp warms", "the lamp glows"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			const card = `{"video_generation":true,"video_keyframes":true,"video_min_frames":1,"video_max_frames":8,"video_max_long_frames":40,
				"video_frame_step":1,"video_fps_num":8,"video_fps_den":1}`
			fleet := &videoFleet{catalogue: `{"data":[{"id":"first","metadata":{"family_name":"minimax_h3"},"capabilities":` + card + `}]}`}
			q, a := newVideoQueue(t, fleet)
			if err := q.Store().Models.SaveModelCapabilities(t.Context(), map[string]json.RawMessage{"first": json.RawMessage(card)}); err != nil {
				t.Fatal(err)
			}
			// Library's guides, none saved: its own table, as Library itself builds on this package.
			if err := q.Store().Write(t.Context(), func(tx *sql.Tx) error {
				_, err := tx.Exec("CREATE TABLE library_items(owner_id INTEGER, kind TEXT, id TEXT, data TEXT)")
				return err
			}); err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(fleet)
			t.Cleanup(server.Close)
			client := radiance.New(server.URL, "")
			client.Fits = q.Store().Models
			q.SetProvider("video", provider.Radiance(q.Store(), q.Files(), client, time.Millisecond)["video"])
			q.SetPrepare(func(_ context.Context, _ accounts.Account, job *jobs.Job, _ map[string]json.RawMessage) error {
				job.InParts = c.parts != nil
				return nil
			})
			q.SetExpand(func(_ context.Context, _ accounts.Account, _ *jobs.Job, params map[string]json.RawMessage) error {
				if parts := jobrequest.ClipParts(params); len(parts) > 0 {
					for i := range parts {
						parts[i].Prompt = c.parts[i]
					}
					jobrequest.SetClipParts(params, parts)
				}
				return nil
			})
			var refs []provenance.Reference
			for i, role := range []string{"start", "end"} {
				picture := image.NewGray(image.Rect(0, 0, 8, 8))
				picture.SetGray(0, 0, color.Gray{Y: uint8(100 * (i + 1))})
				var data bytes.Buffer
				if err := png.Encode(&data, picture); err != nil {
					t.Fatal(err)
				}
				item, err := q.Files().Receive(t.Context(), io.NopCloser(&data), a.ID, role+".png", provenance.Origin{Kind: "upload"})
				if err != nil {
					t.Fatal(err)
				}
				refs = append(refs, provenance.Reference{ID: item.ID, Role: role})
			}
			const written = h3.FirstFrame + "\n\nthe lamp is lit"
			request, _ := json.Marshal(map[string]any{"prompt": written, "seconds": json.RawMessage(c.seconds)})
			job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", References: refs, Request: request})
			if err != nil {
				t.Fatal(err)
			}
			done, _ := last(t, q, a, job)
			if done.Status != "done" || len(done.Results) != 1 {
				t.Fatalf("the clip is %s (%q) with %d results", done.Status, done.Error, len(done.Results))
			}
			fleet.mu.Lock()
			var prompts []string
			for _, request := range fleet.sent {
				prompts = append(prompts, text(request["prompt"]))
			}
			fleet.mu.Unlock()
			if len(prompts) != max(1, len(c.parts)) || !strings.Contains(prompts[len(prompts)-1], "Picture 2 (from Shot 1) aligns with") {
				t.Fatalf("sent %q", prompts)
			}
			history, err := q.Store().Items.MediaPromptHistory(t.Context(), a.ID, done.Results[0].ID)
			if err != nil || len(history) == 0 {
				t.Fatalf("history %+v: %v", history, err)
			}
			if step := history[len(history)-1]; step.Step != provenance.StepSent || step.Prompt != strings.Join(prompts, "\n\n") {
				t.Errorf("the sent step holds %q, want %q", step.Prompt, prompts)
			}
			if history[0].Prompt != written {
				t.Errorf("the first step holds %q, want it as written", history[0].Prompt)
			}
			if made, err := q.Store().Items.Media(t.Context(), a.ID, done.Results[0].ID); err != nil || made.Prompt != written || strings.Contains(made.Settings.Sent, "Picture 2") {
				t.Errorf("the clip keeps %q, sent %q: %v", made.Prompt, made.Settings.Sent, err)
			}
		})
	}
}
