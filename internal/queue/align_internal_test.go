package queue

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestH3FramesLeadThePrompt(t *testing.T) {
	var card radiance.Model
	if err := json.Unmarshal([]byte(`{"id":"h3","metadata":{"family_name":"minimax_h3"},"capabilities":{"video_generation":true,
		"video_min_frames":17,"video_max_frames":241,"video_frame_step":8,"video_fps_num":24,"video_fps_den":1}}`), &card); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		start, end bool
		prompt     string
		want       string
	}{
		{true, false, "a wave breaks", h3.FirstFrame + "\n\na wave breaks"},
		{true, false, h3.FirstFrame + "\n\na wave breaks", h3.FirstFrame + "\n\na wave breaks"},
		// 5 s at 24 fps is 120 frames, which runs as 121.
		{false, true, "a wave breaks", "<Picture 1> (from [Shot 1]) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
		{true, true, h3.FirstFrame + "\n\na wave breaks", "Picture 2 (from Shot 1) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
		{true, true, "a wave breaks", "Picture 2 (from Shot 1) aligns with the 5.04-second mark of the target video.\n\na wave breaks"},
	} {
		request := map[string]json.RawMessage{"prompt": json.RawMessage(`"` + strings.ReplaceAll(c.prompt, "\n", `\n`) + `"`), "seconds": json.RawMessage(`"5"`)}
		var got string
		_ = json.Unmarshal(frameLine(card, c.start, c.end, request)["prompt"], &got)
		if !strings.HasSuffix(got, c.want) || strings.Count(got, "\n\n") != 1 {
			t.Errorf("start %v, end %v, %q sent %q, want it to end %q", c.start, c.end, c.prompt, got, c.want)
		}
	}
}

// A video job admitted with a step count before its model's card said it runs a fixed schedule goes
// again without one.
func TestAFixedScheduleVideoGoesWithoutSteps(t *testing.T) {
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
	video, err := p.start(t.Context(), store.Job{Model: "fast"}, request)
	if err != nil || video.ID != "video-1" || len(sent) != 2 || sent[0] != "8" || sent[1] != "" || request["num_inference_steps"] != nil {
		t.Fatalf("sent steps %q and kept %s: %+v %v", sent, request["num_inference_steps"], video, err)
	}
}
