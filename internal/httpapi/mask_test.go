package httpapi_test

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	pngcodec "image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// madeImage runs an image job on the fake Radiance and returns its 64×48 result.
func madeImage(t *testing.T, f apitest.Fixture, events *bufio.Reader) int64 {
	t.Helper()
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree"}}`, nil, 202).Body.Close()
	return doneResult(t, events)
}

func doneResult(t *testing.T, events *bufio.Reader) int64 {
	t.Helper()
	var done store.Job
	if err := json.Unmarshal(apitest.EventOf(t, events, "job.done").Data, &done); err != nil || len(done.Results) != 1 {
		t.Fatalf("job result: %+v %v", done, err)
	}
	return done.Results[0].ID
}

// maskURL is a PNG data URL of a black mask with a white square to repaint.
func maskURL(t *testing.T, width, height int) string {
	t.Helper()
	mask := image.NewGray(image.Rect(0, 0, width, height))
	for y := range height / 2 {
		for x := range width / 2 {
			mask.SetGray(x, y, color.Gray{Y: 255})
		}
	}
	var data bytes.Buffer
	if err := pngcodec.Encode(&data, mask); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes())
}

func TestMasksInpaintWhereTheModelCan(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	var instruction atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" && instruction.Load() {
			io.WriteString(w, `{"object":"list","data":[{"id":"fixture-image","state":"resident","capabilities":{"image_generation":true,"image_edit":true,"image_edit_mask":false}}]}`)
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	picture := madeImage(t, f, events)
	edit := func(mask string, references string, status int) *http.Response {
		t.Helper()
		body := fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"a red gum tree","references":%s,"mask":%q}}`,
			radiancefake.ImageModel, references, mask)
		return apitest.Request(t, f, "POST", "/api/jobs", body, nil, status)
	}
	edit(maskURL(t, 64, 48), fmt.Sprintf(`[{"id":%d}]`, picture), 202).Body.Close()
	doneResult(t, events)
	for _, refused := range []*http.Response{
		edit(maskURL(t, 32, 32), fmt.Sprintf(`[{"id":%d}]`, picture), 400),
		edit(maskURL(t, 64, 48), "[]", 400),
		edit("not a picture", fmt.Sprintf(`[{"id":%d}]`, picture), 400),
	} {
		if body := apitest.ReadJSON[map[string]string](t, refused); body["field"] != "request.mask" {
			t.Fatalf("refusal: %v", body)
		}
	}
	instruction.Store(true)
	models := apitest.ReadJSON[struct {
		Data []struct{ Capabilities queue.Capabilities }
	}](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200))
	if len(models.Data) != 1 || models.Data[0].Capabilities.Inpaint {
		t.Fatalf("an instruction edit model can't inpaint: %+v", models)
	}
	if body := apitest.ReadJSON[map[string]string](t, edit(maskURL(t, 64, 48), fmt.Sprintf(`[{"id":%d}]`, picture), 400)); !strings.Contains(body["error"], "can't paint within a mask") {
		t.Fatalf("refusal: %v", body)
	}
}

func TestModelCardLimitsShapeImageJobs(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	sizes := make(chan string, 4)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/generations" {
			body, _ := io.ReadAll(r.Body)
			var sent struct{ Size, Background string }
			_ = json.Unmarshal(body, &sent)
			sizes <- strings.TrimSpace(sent.Size + " " + sent.Background)
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	// Studio learns the cards' limits as it lists them.
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	picture := madeImage(t, f, events)
	<-sizes
	job := func(model, settings string, status int) *http.Response {
		t.Helper()
		return apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"a gum tree",%s}}`, model, settings), nil, status)
	}
	three := fmt.Sprintf(`"references":[{"id":%d},{"id":%d},{"id":%d}]`, picture, picture, picture)
	for _, refused := range []struct{ request, field string }{
		{three, "request.references"},
		{`"size":"512x512"`, "request.size"},
	} {
		if body := apitest.ReadJSON[map[string]string](t, job(radiancefake.InpaintModel, refused.request, 400)); body["field"] != refused.field {
			t.Fatalf("refusal of %s: %v", refused.request, body)
		}
	}
	job(radiancefake.InpaintModel, `"size":"250x250"`, 202).Body.Close()
	doneResult(t, events)
	if got := <-sizes; got != "240x240" {
		t.Fatalf("size sent: %s", got)
	}
	job(radiancefake.ImageModel, `"size":"512x512"`, 202).Body.Close()
	doneResult(t, events)
	if got := <-sizes; got != "512x512" {
		t.Fatalf("size sent without limits: %s", got)
	}
	// Only a card that says it makes a transparent background gets one.
	job(radiancefake.InpaintModel, `"size":"240x240","background":"transparent"`, 202).Body.Close()
	doneResult(t, events)
	if got := <-sizes; got != "240x240 transparent" {
		t.Fatalf("transparent model sent: %s", got)
	}
	job(radiancefake.ImageModel, `"size":"512x512","background":"transparent"`, 202).Body.Close()
	doneResult(t, events)
	if got := <-sizes; got != "512x512" {
		t.Fatalf("opaque model sent: %s", got)
	}
}

func TestMaskModelMasksAPicturesSubject(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	picture := madeImage(t, f, apitest.Stream(t, f, ""))
	response := apitest.Request(t, f, "POST", fmt.Sprintf("/api/media/%d/mask", picture), "", nil, 200)
	defer response.Body.Close()
	mask, err := pngcodec.Decode(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if size := mask.Bounds().Size(); size != image.Pt(64, 48) {
		t.Fatalf("mask size: %v", size)
	}
	if y, _, _, _ := mask.At(32, 24).RGBA(); y == 0 {
		t.Fatal("the subject is not masked")
	}
}

func TestEditsSendTheirStrengthAndCropAroundTheMask(t *testing.T) {
	t.Parallel()
	fake := radiancefake.New()
	sent := make(chan map[string]any, 2)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/images/edits" {
			body, _ := io.ReadAll(r.Body)
			var fields map[string]any
			_ = json.Unmarshal(body, &fields)
			sent <- fields
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	// Studio learns the cards as it lists them.
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	picture := madeImage(t, f, events)
	body := fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"a red gum tree","size":"64x48","strength":0.6,"feather":8,"references":[{"id":%d}],"mask":%q}}`,
		radiancefake.InpaintModel, picture, maskURL(t, 64, 48))
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
	doneResult(t, events)
	got := <-sent
	if got["strength"] != 0.6 || got["mask_feather"] != 8.0 || got["mask_crop"] != true || got["size"] != nil {
		t.Fatalf("a masked edit sent strength %v, feather %v, crop %v and size %v", got["strength"], got["mask_feather"], got["mask_crop"], got["size"])
	}
	// Without a mask, a strength goes alone.
	body = fmt.Sprintf(`{"kind":"image","model":%q,"request":{"prompt":"a red gum tree","strength":0.6,"feather":8,"references":[{"id":%d}]}}`,
		radiancefake.InpaintModel, picture)
	apitest.Request(t, f, "POST", "/api/jobs", body, nil, 202).Body.Close()
	doneResult(t, events)
	got = <-sent
	if got["strength"] != 0.6 || got["mask_feather"] != nil || got["mask_crop"] != nil {
		t.Fatalf("an edit without a mask sent strength %v, feather %v and crop %v", got["strength"], got["mask_feather"], got["mask_crop"])
	}
}
