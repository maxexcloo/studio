package provider

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
)

func TestH3FramesLeadThePrompt(t *testing.T) {
	t.Parallel()
	var card radiance.Model
	if err := json.Unmarshal([]byte(`{"id":"h3","metadata":{"family_name":"minimax_h3"},"capabilities":{"video_generation":true,
		"video_min_frames":17,"video_max_frames":241,"video_frame_step":8,"video_fps_num":24,"video_fps_den":1}}`), &card); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		start, end bool
		refImages  int
		prompt     string
		want       string
	}{
		{true, false, 0, "a wave breaks", h3.FirstFrame + "\n\na wave breaks"},
		{true, false, 0, h3.FirstFrame + "\n\na wave breaks", h3.FirstFrame + "\n\na wave breaks"},
		// 5 s at 24 fps is 120 frames, which runs as 121.
		{false, true, 0, "a wave breaks", "<Picture 1> (from [Shot 1]) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
		{true, true, 0, h3.FirstFrame + "\n\na wave breaks", "Picture 2 (from Shot 1) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
		{true, true, 0, "a wave breaks", "Picture 2 (from Shot 1) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
		// With M reference pictures, Radiance numbers ref_image_1..M as Picture 1..M, then first/last as M+1 / M+2.
		{true, false, 2, "a wave breaks", "<Picture 3> (from [Shot 1]) is fully referenced.\n\na wave breaks"},
		{true, true, 2, "a wave breaks", "Picture 3 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 4 (from Shot 1) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
	} {
		request := map[string]json.RawMessage{"prompt": json.RawMessage(`"` + strings.ReplaceAll(c.prompt, "\n", `\n`) + `"`), "seconds": json.RawMessage(`"5"`)}
		var got string
		_ = json.Unmarshal(frameLine(card, models.Prompting{Format: h3.Sections}, c.start, c.end, c.refImages, request)["prompt"], &got)
		if !strings.HasSuffix(got, c.want) || strings.Count(got, "\n\n") != 1 {
			t.Errorf("start %v, end %v, refs %d, %q sent %q, want it to end %q", c.start, c.end, c.refImages, c.prompt, got, c.want)
		}
	}
}

// A video job admitted with a step count before its model's card said it runs a fixed schedule goes
// again without one.
func TestAFixedScheduleVideoGoesWithoutSteps(t *testing.T) {
	t.Parallel()
	var sent []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]json.RawMessage
		_ = json.NewDecoder(r.Body).Decode(&body)
		sent = append(sent, string(body["num_inference_steps"]))
		if body["num_inference_steps"] != nil {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"num_inference_steps: this model runs the schedule it was trained on: 9 sigma grid points, the last one 0"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"id":"video-1"}`))
	}))
	defer server.Close()
	p := videoProvider{client: radiance.New(server.URL, "")}
	request := map[string]json.RawMessage{"model": json.RawMessage(`"fast"`), "num_inference_steps": json.RawMessage("8")}
	video, err := p.start(t.Context(), jobs.Job{Model: "fast"}, request, func(map[string]json.RawMessage) error { return nil })
	if err != nil || video.ID != "video-1" || len(sent) != 2 || sent[0] != "8" || sent[1] != "" || request["num_inference_steps"] != nil {
		t.Fatalf("sent steps %q and kept %s: %+v %v", sent, request["num_inference_steps"], video, err)
	}
}

// A clip's first frame is cropped to the video's size, as Radiance crops its last, never stretched to it. An
// extension's is stretched, as the join stretches it back.
func TestAFirstFrameIsCropped(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ field, action, want string }{
		{"first_frame", "animate", "center"}, {"first_frame", "", "center"}, {"first_frame", "extend", ""}, {"input_reference", "animate", ""},
	} {
		var mode []string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mode = append(mode, r.FormValue("first_frame_mode"))
			_, _ = w.Write([]byte(`{"id":"video-1"}`))
		}))
		defer server.Close()
		request := map[string]json.RawMessage{"model": json.RawMessage(`"m"`), "prompt": json.RawMessage(`"p"`), c.field: json.RawMessage(`"data:image/png;base64,AA=="`)}
		if _, err := (videoProvider{client: radiance.New(server.URL, "")}).start(t.Context(), jobs.Job{Model: "m", Action: c.action}, request, func(map[string]json.RawMessage) error { return nil }); err != nil {
			t.Fatal(err)
		}
		if len(mode) != 1 || mode[0] != c.want || request["first_frame_mode"] != nil {
			t.Errorf("%s to %q went as %q, want %q", c.field, c.action, mode, c.want)
		}
	}
}
