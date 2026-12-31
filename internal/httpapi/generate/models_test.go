package generate_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// The model list reads Radiance's once however many models it has, and answers a page that has it
// already with no body until it changes.
func TestModelsAreReadOnceAndRevalidated(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	var extra atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		asked.Add(1)
		cards := []string{}
		for i := range 30 {
			cards = append(cards, fmt.Sprintf(`{"id":"gum-%d","capabilities":{"tasks":["text-to-image"]}}`, i))
		}
		if extra.Load() {
			cards = append(cards, `{"id":"wattle","capabilities":{"tasks":["text-to-image"]}}`)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"data":[%s]}`, strings.Join(cards, ","))
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)

	asked.Store(0)
	res := apitest.Request(t, f, "GET", "/api/models", "", nil, 200)
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || !strings.Contains(string(body), "gum-29") {
		t.Fatalf("models: %s %v", body, err)
	}
	if n := asked.Load(); n != 1 {
		t.Errorf("one model list asked Radiance %d times, want once", n)
	}
	tag := res.Header.Get("ETag")
	if !strings.HasPrefix(tag, `W/"`) {
		t.Fatalf("ETag %q", tag)
	}
	same := apitest.Request(t, f, "GET", "/api/models", "", map[string]string{"If-None-Match": tag}, http.StatusNotModified)
	rest, _ := io.ReadAll(same.Body)
	same.Body.Close()
	if len(rest) != 0 || same.Header.Get("ETag") != tag {
		t.Errorf("unchanged models answered %d bytes and ETag %q", len(rest), same.Header.Get("ETag"))
	}
	extra.Store(true)
	changed := apitest.Request(t, f, "GET", "/api/models", "", map[string]string{"If-None-Match": tag}, 200)
	changed.Body.Close()
	if changed.Header.Get("ETag") == tag {
		t.Error("changed models kept their ETag")
	}
}

func TestModelsCarryComposerCapabilities(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	defer f.Stop()
	models := apitest.ReadJSON[struct {
		Data []struct {
			ID           string
			Capabilities json.RawMessage
		}
	}](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
	got := map[string]string{}
	for _, model := range models.Data {
		got[model.ID] = string(model.Capabilities)
	}
	want := map[string]string{
		// An edit model whose card doesn't say its edits take a mask gets no mask editor, and
		// takes MaxReferences pictures where the card doesn't say how many; its card's adapter
		// bases offer LoRAs. Its defaults are what Radiance fills in, not the card's own 50 steps.
		radiancefake.ImageModel:       `{"kind":"image","speed":"quality","references":4,"edit":true,"defaultSize":"1024x1024","batch":16,"loras":true,"guidance":5,"defaultSteps":20,"stepRange":[10,30],"guidanceRange":[3,8],"loraRank":64}`,
		radiancefake.InpaintModel:     `{"kind":"image","speed":"quality","references":2,"edit":true,"inpaint":true,"strength":true,"feather":true,"maxPixels":65536,"sizeMultiple":16,"negative":true,"transparent":true}`,
		radiancefake.VideoModel:       `{"kind":"video","speed":"quality","references":1,"promptTokens":512,"samplers":["euler","res_multistep"],"schedulers":["normal","simple","beta","beta_57"],"audio":true,"defaultSize":"1344x768","length":{"minFrames":17,"maxFrames":161,"frameStep":4,"fps":16},"startFrame":true}`,
		radiancefake.FramesVideoModel: `{"kind":"video","speed":"quality","references":1,"promptTokens":512,"length":{"minFrames":9,"maxFrames":241,"frameStep":8,"fps":23.976023976023978},"startFrame":true,"endFrame":true,"videoReferences":2,"videoClips":1,"videoSounds":1,"song":true}`,
		radiancefake.ChatModel:        `{"kind":"chat","vision":true}`,
		// A pool lists once; its members are not offered.
		radiancefake.PoolModel:             `{"kind":"image","speed":"quality","references":8,"edit":true}`,
		radiancefake.EmbedModel:            `{"kind":"embedding"}`,
		radiancefake.ColdModel:             `{"kind":"image","speed":"fast","loras":true,"loraRank":16}`,
		radiancefake.RestorationModel:      `{"kind":"upscale"}`,
		radiancefake.VideoRestorationModel: `{"kind":"upscale"}`,
		radiancefake.MaskModel:             `{"kind":"mask"}`,
		radiancefake.FineMaskModel:         `{"kind":"mask"}`,
		radiancefake.MusicModel:            `{"kind":"audio","audioKind":"music","maxSeconds":360,"instructions":true,"instructionsRequired":true}`,
		radiancefake.SpeechModel:           `{"kind":"audio","audioKind":"speech","maxSeconds":41,"instructions":true,"voice":true,"builtInVoices":["Coral","Wren"],"voiceLibrary":true,"audioReferences":2}`,
		// A card from before audio_kind isn't offered for audio.
		radiancefake.PlainAudioModel: `{"kind":"other"}`,
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("capabilities: %v", got)
	}
	// 161 frames at 16 a second is 10.06 seconds; a longer clip is refused before Radiance sees it.
	job := func(seconds string, status int) *http.Response {
		t.Helper()
		return apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"video","model":%q,"request":{"prompt":"surf","seconds":%s}}`, radiancefake.VideoModel, seconds), nil, status)
	}
	if body := apitest.ReadJSON[map[string]string](t, job(`10.1`, 400)); body["field"] != "request.seconds" {
		t.Fatalf("refusal: %v", body)
	}
	job(`10.0625`, 202).Body.Close()
}
