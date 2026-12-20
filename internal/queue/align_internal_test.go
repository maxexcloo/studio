package queue

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/radiance"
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
