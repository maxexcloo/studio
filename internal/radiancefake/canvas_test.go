package radiancefake_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// Radiance refuses a clip's size off its steps, so Studio's client asks by shape and short side, and
// a size the model does make still comes out exactly so.
func TestAnySizeOfClipReachesOneTheModelMakes(t *testing.T) {
	t.Parallel()
	var made, target string
	fake := radiancefake.New()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var fields map[string]any
		_ = json.NewDecoder(r.Body).Decode(&fields)
		width, height, _ := radiancefake.Canvas(fields)
		sent, _ := json.Marshal(fields["target"])
		made, target = fmt.Sprintf("%dx%d", width, height), string(sent)
		body, _ := json.Marshal(fields)
		again := httptest.NewRequest(r.Method, r.URL.Path, strings.NewReader(string(body)))
		again.Header = r.Header
		fake.ServeHTTP(w, again)
	}))
	defer server.Close()
	client := radiance.New(server.URL, "local-fixture")
	for size, want := range map[string]string{
		"1344x768": "1344x768", "768x1344": "768x1344", "1024x1024": "1024x1024", "1280x704": "1280x704", "832x480": "832x480",
		"1344x752": "1344x768", "752x1344": "768x1344", "1360x768": "1344x768", "848x480": "832x480", "1280x720": "1280x704",
		"720x1280": "704x1280", "640x640": "640x640", "1008x1008": "1024x1024", "1920x1088": "1344x768",
	} {
		request := map[string]json.RawMessage{"model": json.RawMessage(`"` + radiancefake.VideoModel + `"`), "size": json.RawMessage(`"` + size + `"`)}
		if _, err := client.StartVideo(t.Context(), request); err != nil || made != want {
			t.Errorf("%s made %s, want %s: %v", size, made, want, err)
		}
		if string(request["size"]) != `"`+size+`"` || request["target"] != nil {
			t.Errorf("sending %s changed the job's own request to %s and %s", size, request["size"], request["target"])
		}
	}
	// What a target already holds goes along, and one that frames the clip itself is left to Radiance.
	request := map[string]json.RawMessage{"model": json.RawMessage(`"` + radiancefake.VideoModel + `"`), "size": json.RawMessage(`"1280x720"`),
		"target": json.RawMessage(`{"duration_seconds":5}`)}
	if _, err := client.StartVideo(t.Context(), request); err != nil || target != `{"aspect_ratio":"16:9","duration_seconds":5,"short_edge":720}` {
		t.Errorf("sent the target %s: %v", target, err)
	}
	request["target"] = json.RawMessage(`{"aspect_ratio":"1:1"}`)
	if _, err := client.StartVideo(t.Context(), request); err == nil {
		t.Error("a clip framed twice was taken")
	}

	// Sent as it is, a size off the steps is refused, as on live.
	refused := httptest.NewRecorder()
	fake.ServeHTTP(refused, httptest.NewRequest("POST", "/v1/videos", strings.NewReader(`{"model":"`+radiancefake.VideoModel+`","size":"1344x752"}`)))
	if refused.Code != http.StatusBadRequest || !strings.Contains(refused.Body.String(), "size: 1344x752 is not a size") {
		t.Errorf("the fake answered %d %s", refused.Code, refused.Body)
	}
}
