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
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// sectionedQueue is a video queue whose one model, of the capabilities in card, takes its prompts in sections.
func sectionedQueue(t *testing.T, card string) (*videoFleet, *queue.Queue, accounts.Account) {
	t.Helper()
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
	client := radiance.New("http://radiance", "").Via(httptest.NewTestServer(t, fleet).Client().Transport)
	client.Fits = q.Store().Models
	q.SetProvider("video", provider.Radiance(q.Store(), q.Files(), client, time.Millisecond)["video"])
	return fleet, q, a
}

// pictures are references in roles, each to an uploaded picture of its own.
func pictures(t *testing.T, q *queue.Queue, a accounts.Account, roles ...string) (refs []provenance.Reference) {
	t.Helper()
	for i, role := range roles {
		picture := image.NewGray(image.Rect(0, 0, 8, 8))
		picture.SetGray(0, 0, color.Gray{Y: uint8(50 * (i + 1))})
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
	return refs
}

// prompts are those of the videos asked for so far, in order.
func (v *videoFleet) prompts() (out []string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	for _, request := range v.sent {
		out = append(out, text(request["prompt"]))
	}
	return out
}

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
			synctest.Test(t, func(t *testing.T) {
				const card = `{"video_generation":true,"video_keyframes":true,"video_min_frames":1,"video_max_frames":8,"video_max_long_frames":40,
				"video_frame_step":1,"video_fps_num":8,"video_fps_den":1}`
				fleet, q, a := sectionedQueue(t, card)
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
				const written = h3.FirstFrame + "\n\nthe lamp is lit"
				request, _ := json.Marshal(map[string]any{"prompt": written, "seconds": json.RawMessage(c.seconds)})
				job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", References: pictures(t, q, a, "start", "end"), Request: request})
				if err != nil {
					t.Fatal(err)
				}
				done, _ := last(t, q, a, job)
				if done.Status != "done" || len(done.Results) != 1 {
					t.Fatalf("the clip is %s (%q) with %d results", done.Status, done.Error, len(done.Results))
				}
				prompts := fleet.prompts()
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
		})
	}
}

// The motion writer calls the picture a clip starts from <Picture 1> and the one it ends on <Picture 2>,
// but Radiance numbers a character's and any other reference pictures first. What is sent names each
// picture by the number Radiance gives it, in the line that leads it and in its description alike.
func TestAClipWithReferencesNamesItsOwnFrames(t *testing.T) {
	t.Parallel()
	const card = `{"video_generation":true,"video_keyframes":true,"video_keyframes_with_refs":true,"video_max_ref_images":3,
		"video_min_frames":1,"video_max_frames":8,"video_frame_step":1,"video_fps_num":8,"video_fps_den":1}`
	const sound = "\n\noverall_soundscape: A hum.\n\nnon_diegetic_music: N/A"
	const opens = "integrated_multimodal_description: [Shot 1] The lamp shown in <Picture 1> warms"
	for name, c := range map[string]struct {
		roles        []string
		prompt, want string
	}{
		"start, no reference": {[]string{"start"}, h3.FirstFrame + "\n\n" + opens + "." + sound, h3.FirstFrame + "\n\n" + opens + "." + sound},
		"start, one reference": {[]string{"start", "reference"}, h3.FirstFrame + "\n\n" + opens + "." + sound,
			strings.ReplaceAll(h3.FirstFrame+"\n\n"+opens+"."+sound, "<Picture 1>", "<Picture 2>")},
		"start, two references, the start last": {[]string{"reference", "reference", "start"}, h3.FirstFrame + "\n\n" + opens + "." + sound,
			strings.ReplaceAll(h3.FirstFrame+"\n\n"+opens+"."+sound, "<Picture 1>", "<Picture 3>")},
		"start and end, one reference": {[]string{"start", "end", "reference"}, h3.FirstFrame + "\n\n" + opens + " into <Picture 2>." + sound,
			"How the reference pictures align with the target video \u2014 Picture 2 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 3 (from Shot 1) aligns with the 1.00-second mark of the target video.\n\n" +
				"integrated_multimodal_description: [Shot 1] The lamp shown in <Picture 2> warms into <Picture 3>." + sound},
		"start and end, two references": {[]string{"start", "end", "reference", "reference"}, h3.FirstFrame + "\n\n" + opens + " into <Picture 2>." + sound,
			"How the reference pictures align with the target video \u2014 Picture 3 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 4 (from Shot 1) aligns with the 1.00-second mark of the target video.\n\n" +
				"integrated_multimodal_description: [Shot 1] The lamp shown in <Picture 3> warms into <Picture 4>." + sound},
		// Without the first-frame line, a prompt written with its references in view numbers them as Radiance does.
		"end, one reference": {[]string{"end", "reference"}, opens + " into <Picture 2>." + sound,
			"How the reference pictures align with the target video \u2014 <Picture 2> (from [Shot 1]) aligns with the 1.00-second mark of the target video.\n\n" + opens + " into <Picture 2>." + sound},
		"end, two references": {[]string{"end", "reference", "reference"}, opens + " into <Picture 3>." + sound,
			"How the reference pictures align with the target video \u2014 <Picture 3> (from [Shot 1]) aligns with the 1.00-second mark of the target video.\n\n" + opens + " into <Picture 3>." + sound},
		"start its writer numbered after the reference": {[]string{"start", "reference"}, opens + " as <Picture 2> does." + sound,
			strings.ReplaceAll(h3.FirstFrame, "<Picture 1>", "<Picture 2>") + "\n\n" + opens + " as <Picture 2> does." + sound},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			synctest.Test(t, func(t *testing.T) {
				fleet, q, a := sectionedQueue(t, card)
				request, _ := json.Marshal(map[string]any{"prompt": c.prompt, "seconds": "1"})
				job, err := q.Admit(t.Context(), a, jobs.Job{Kind: "video", Model: "first", References: pictures(t, q, a, c.roles...), Request: request})
				if err != nil {
					t.Fatal(err)
				}
				if done, _ := last(t, q, a, job); done.Status != "done" {
					t.Fatalf("the clip is %s (%q)", done.Status, done.Error)
				}
				if sent := fleet.prompts(); len(sent) != 1 || sent[0] != c.want {
					t.Errorf("sent %q, want %q", sent, c.want)
				}
			})
		})
	}
}
