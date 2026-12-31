package seeing

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestALookSaysYesOrNoWithAReason(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		role, reply string
		want        Seen
		unanswered  bool
	}{
		"whole":              {"body", `{"count":1,"whole":true,"fault":""}`, Seen{Whole: true}, false},
		"a sheet":            {"turnaround", `{"count":3,"whole":true,"fault":"none"}`, Seen{Whole: true}, false},
		"a limb":             {"body", `{"count":1,"whole":false,"fault":"The left arm is missing"}`, Seen{Fault: "The left arm is missing"}, false},
		"two of them":        {"body", `{"count":2,"whole":true,"fault":""}`, Seen{Fault: "Shows the person 2 times, not 1"}, false},
		"a sheet's extra":    {"turnaround", `{"count":4,"whole":true,"fault":""}`, Seen{Fault: "Shows the person 4 times, not 3"}, false},
		"no without why":     {"body", `{"count":1,"whole":false,"fault":"None."}`, Seen{}, true},
		"an answer left out": {"body", `{"count":1}`, Seen{}, true},
		"no answer":          {"body", `I can't tell.`, Seen{}, true},
		"no such role":       {"hands", `{"count":1,"whole":true,"fault":""}`, Seen{}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/models" {
					io.WriteString(w, `{"data":[{"id":"vis","state":"resident","capabilities":{"chat":true,"image":true}}]}`)
					return
				}
				chunk, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": test.reply}, "finish_reason": "stop"}}})
				w.Header().Set("Content-Type", "text/event-stream")
				io.WriteString(w, "data: "+string(chunk)+"\n\ndata: [DONE]\n\n")
			}))
			defer srv.Close()
			got, err := Eye{Server: radiance.New(srv.URL, ""), Model: "vis"}.Character(t.Context(), test.role, "a sailor", "data:image/png;base64,AA==")
			if got != test.want || (err != nil) != test.unanswered {
				t.Errorf("saw %+v, %v; want %+v", got, err, test.want)
			}
		})
	}
}
