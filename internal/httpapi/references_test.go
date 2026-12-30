package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestReferenceRolesReachRadianceOrAreRefused(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := apitest.Studio(t, t.TempDir(), url)
	// Listing the models records their cards, which say how each takes references.
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	pixel, _ := base64.StdEncoding.DecodeString(apitest.PNG)
	// picture stores a distinct image, the pixel with a marker after its end.
	picture := func(marker string) (items.Media, []byte) {
		t.Helper()
		data := append(append([]byte{}, pixel...), marker...)
		item, err := f.Files.Ingest(t.Context(), marker, media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png",
			Model: radiancefake.ImageModel, Prompt: marker}, Body: io.NopCloser(bytes.NewReader(data))})
		if err != nil {
			t.Fatal(err)
		}
		return item, data
	}
	face, faceData := picture("face")
	street, streetData := picture("street")
	events := apitest.Stream(t, f, "")
	run := func(kind, model string, references ...string) int64 {
		t.Helper()
		job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":%q,"model":%q,"request":{"prompt":"x","references":[%s]}}`, kind, model, strings.Join(references, ",")), nil, 202))
		apitest.Until(t, events, func(ev apitest.Event) bool {
			if ev.Kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.Data)
			}
			return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
		})
		return job.ID
	}
	dataURL := func(raw json.RawMessage) bool {
		var p struct {
			URL string `json:"image_url"`
		}
		return json.Unmarshal(raw, &p) == nil && strings.HasPrefix(p.URL, "data:image/png;base64,")
	}
	reference := func(id int64, role string) string { return fmt.Sprintf(`{"id":%d,"role":%q}`, id, role) }

	edit := run("image", radiancefake.ImageModel, reference(face.ID, "reference"))
	var images []json.RawMessage
	sent, _ := rec.sent("/v1/images/edits")
	_ = json.Unmarshal(sent["images"], &images)
	_, leaked := sent["references"]
	if len(images) != 1 || !dataURL(images[0]) || leaked {
		t.Fatalf("an image reference did not reach Radiance's edit pictures alone: %s", images)
	}
	done, err := f.DB.Jobs.Job(t.Context(), 1, edit)
	if err != nil {
		t.Fatal(err)
	}
	result, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(result.Settings.References, []provenance.Reference{{ID: face.ID, Role: "reference"}}) {
		t.Fatalf("the result should record its references: %+v", result.Settings)
	}

	run("video", radiancefake.VideoModel, reference(face.ID, "start"))
	sent, files := rec.sent("/v1/videos")
	first, parts := sent["input_reference"], len(files)
	if !dataURL(first) || parts != 0 {
		t.Fatalf("a video's start reference did not reach Radiance's JSON input_reference: %s, %d file parts", first, parts)
	}

	for _, test := range []struct {
		references []string
		want       map[string][]byte
		task       string
	}{
		{[]string{reference(face.ID, "start"), reference(street.ID, "end")}, map[string][]byte{"first_frame": faceData, "last_frame": streetData}, ""},
		{[]string{reference(street.ID, "end")}, map[string][]byte{"last_frame": streetData}, ""},
		{[]string{reference(face.ID, "reference"), reference(street.ID, "reference")}, map[string][]byte{"ref_image_1": faceData, "ref_image_2": streetData}, `"ref2va"`},
	} {
		run("video", radiancefake.FramesVideoModel, test.references...)
		fields, got := rec.sent("/v1/videos")
		if len(got) != len(test.want) || fields["input_reference"] != nil || string(fields["task"]) != test.task {
			t.Fatalf("references %v reached Radiance as file parts %v and fields %v", test.references, got, fields)
		}
		for name, data := range test.want {
			if !bytes.Equal(got[name], data) {
				t.Fatalf("file part %s carried %q, not %q", name, got[name], data)
			}
		}
	}
	// A stored job keeps the roles it was given, so a retry sends the same parts.
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","references":[%s]}}`, radiancefake.FramesVideoModel, reference(street.ID, "end")), nil, 202))
	if stored := apitest.ReferencesOf(t, f, job.ID); !slices.Equal(stored, []provenance.Reference{{ID: street.ID, Role: "end"}}) {
		t.Fatalf("the job stored its references as %+v", stored)
	}

	for _, refused := range []struct{ kind, model, references string }{
		{"image", radiancefake.ImageModel, `{"id":%d,"role":"style"}`},
		{"video", radiancefake.VideoModel, `{"id":%d,"role":"end"}`},
		{"video", radiancefake.VideoModel, `{"id":%d,"role":"reference"}`},
		{"video", radiancefake.VideoModel, `{"id":%d},{"id":%[1]d,"role":"start"}`},
		{"video", radiancefake.FramesVideoModel, `{"id":%d,"role":"start"},{"id":%[1]d,"role":"reference"}`},
		{"video", radiancefake.FramesVideoModel, `{"id":%d,"role":"reference"},{"id":%[1]d,"role":"reference"},{"id":%[1]d,"role":"reference"}`},
		{"video", radiancefake.FramesVideoModel, `{"id":%d,"role":"style"}`},
	} {
		references := fmt.Sprintf(refused.references, face.ID)
		problem := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":%q,"model":%q,"request":{"prompt":"x","references":[%s]}}`, refused.kind, refused.model, references), nil, 400))
		if problem["field"] != "request.references" {
			t.Fatalf("%s references %s were not refused on their field: %v", refused.kind, references, problem)
		}
	}
}

func TestVideoClipAndSoundReferencesReachRadiance(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := apitest.Studio(t, t.TempDir(), url)
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	// The stand-in ffprobe hears sound in a file holding "fixture soundtrack".
	video := func(data string) items.Media {
		t.Helper()
		item, err := f.Files.Ingest(t.Context(), data, media.Input{Record: items.Media{AccountID: 1, Kind: "video", MIME: "video/mp4",
			Width: 32, Height: 18, Duration: 1, Prompt: data}, Body: io.NopCloser(strings.NewReader(data))})
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	clip, sound := video("clip fixture soundtrack"), video("voice fixture soundtrack")
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d,"role":"video"},{"id":%d,"role":"audio"}]}}`,
		radiancefake.FramesVideoModel, clip.ID, sound.ID), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
	})
	fields, parts := rec.sent("/v1/videos")
	want := map[string]string{"ref_video_1": "clip fixture soundtrack", "ref_video_audio_1": "clip fixture soundtrack", "ref_audio_1": "voice fixture soundtrack"}
	if len(parts) != len(want) || string(fields["task"]) != `"ref2va"` {
		t.Fatalf("a clip and a sound reached Radiance as file parts %v and fields %v", parts, fields)
	}
	for name, data := range want {
		if string(parts[name]) != data {
			t.Fatalf("file part %s carried %q, not %q", name, parts[name], data)
		}
	}
	done, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
	if err != nil {
		t.Fatal(err)
	}
	result, err := f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
	if err != nil || !slices.Equal(result.Settings.References, []provenance.Reference{{ID: clip.ID, Role: "video"}, {ID: sound.ID, Role: "audio"}}) {
		t.Fatalf("the result should record its clip and sound in order: %+v %v", result.Settings.References, err)
	}

	// Muted, the clip goes alone, and the result records it so.
	job = apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d,"role":"video","muted":true}]}}`,
		radiancefake.FramesVideoModel, clip.ID), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
	})
	fields, parts = rec.sent("/v1/videos")
	if len(parts) != 1 || string(parts["ref_video_1"]) != "clip fixture soundtrack" || string(fields["task"]) != `"ref2va"` {
		t.Fatalf("a muted clip reached Radiance as file parts %v and fields %v", parts, fields)
	}
	if done, err = f.DB.Jobs.Job(t.Context(), 1, job.ID); err != nil {
		t.Fatal(err)
	}
	result, err = f.DB.Items.Media(t.Context(), 1, done.Results[0].ID)
	if err != nil || !slices.Equal(result.Settings.References, []provenance.Reference{{ID: clip.ID, Role: "video", Muted: true}}) {
		t.Fatalf("the result should record its muted clip: %+v %v", result.Settings.References, err)
	}
}

func TestASongReachesRadianceAsTheGuideAudio(t *testing.T) {
	t.Parallel()
	rec, url := recordingRadiance(t)
	f := apitest.Studio(t, t.TempDir(), url)
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	song, err := f.Files.Ingest(t.Context(), "song", media.Input{Record: items.Media{AccountID: 1, Kind: "audio", MIME: "audio/mpeg",
		Duration: 1, Prompt: "song"}, Body: io.NopCloser(strings.NewReader("song fixture soundtrack"))})
	if err != nil {
		t.Fatal(err)
	}
	// Only a model whose card takes a song does.
	problem := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d,"role":"song"}]}}`, radiancefake.VideoModel, song.ID), nil, 400))
	if problem["field"] != "request.references" {
		t.Fatalf("a song for a model that takes none was not refused on its field: %v", problem)
	}
	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","references":[{"id":%d,"role":"song"}]}}`, radiancefake.FramesVideoModel, song.ID), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
	})
	fields, parts := rec.sent("/v1/videos")
	if len(parts) != 1 || string(parts["guide_audio"]) != "song fixture soundtrack" || fields["task"] != nil || fields["guide_frame"] != nil {
		t.Fatalf("a song reached Radiance as file parts %v and fields %v", parts, fields)
	}
	// A video's soundtrack is a song too, placed at the frame the request names.
	clip, err := f.Files.Ingest(t.Context(), "clip", media.Input{Record: items.Media{AccountID: 1, Kind: "video", MIME: "video/mp4",
		Width: 32, Height: 18, Duration: 1, Prompt: "clip"}, Body: io.NopCloser(strings.NewReader("clip fixture soundtrack"))})
	if err != nil {
		t.Fatal(err)
	}
	job = apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","guideFrame":48,"references":[{"id":%d,"role":"song"}]}}`, radiancefake.FramesVideoModel, clip.ID), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
	})
	fields, parts = rec.sent("/v1/videos")
	if string(parts["guide_audio"]) != "clip fixture soundtrack" || string(fields["guide_frame"]) != `"48"` {
		t.Fatalf("a video's song reached Radiance as file parts %v and fields %v", parts, fields)
	}
}

func TestPoolReferencesGoToTheMemberRadianceFits(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var model string
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/v1/images/edits" {
			body, _ := io.ReadAll(r.Body)
			var sent struct{ Model string }
			_ = json.Unmarshal(body, &sent)
			mu.Lock()
			model = sent.Model
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	pixel, _ := base64.StdEncoding.DecodeString(apitest.PNG)
	item, err := f.Files.Ingest(t.Context(), "pool", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Model: radiancefake.PoolModel, Prompt: "pool"}, Body: io.NopCloser(bytes.NewReader(pixel))})
	if err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	for _, test := range []struct {
		count int
		want  string
	}{{2, radiancefake.PoolOneCard}, {4, radiancefake.PoolRefs}} {
		references := strings.TrimSuffix(strings.Repeat(fmt.Sprintf(`{"id":%d},`, item.ID), test.count), ",")
		job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":"image","model":%q,"request":{"prompt":"x","references":[%s]}}`, radiancefake.PoolModel, references), nil, 202))
		apitest.Until(t, events, func(ev apitest.Event) bool {
			if ev.Kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.Data)
			}
			return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
		})
		mu.Lock()
		sent := model
		mu.Unlock()
		if sent != radiancefake.PoolModel {
			t.Fatalf("%d references were sent to %q, want the pool", test.count, sent)
		}
		done, err := f.DB.Jobs.Job(t.Context(), 1, job.ID)
		if err != nil || done.Model != radiancefake.PoolModel || len(done.ResultIDs) == 0 {
			t.Fatalf("the job should keep the pool as its model and save a result: %v %+v", err, done)
		}
		result, err := f.DB.Items.Media(t.Context(), 1, done.ResultIDs[0])
		if err != nil || result.Settings.Served != test.want {
			t.Fatalf("%d references were served by %q, want %q: %v", test.count, result.Settings.Served, test.want, err)
		}
	}
}

// sentRadiance is a fake Radiance that records each POST's fields as JSON and, for a multipart
// form, its file parts' bytes, by path.
type sentRadiance struct {
	mu     sync.Mutex
	fields map[string]map[string]json.RawMessage
	files  map[string]map[string][]byte
}

func recordingRadiance(t *testing.T) (*sentRadiance, string) {
	t.Helper()
	rec := &sentRadiance{fields: map[string]map[string]json.RawMessage{}, files: map[string]map[string][]byte{}}
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			body, _ := io.ReadAll(r.Body)
			fields, parts := map[string]json.RawMessage{}, map[string][]byte{}
			if kind, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); kind == "multipart/form-data" {
				form := multipart.NewReader(bytes.NewReader(body), params["boundary"])
				for part, err := form.NextPart(); err == nil; part, err = form.NextPart() {
					data, _ := io.ReadAll(part)
					if part.FileName() != "" {
						parts[part.FormName()] = data
					} else {
						fields[part.FormName()], _ = json.Marshal(string(data))
					}
				}
			} else {
				_ = json.Unmarshal(body, &fields)
			}
			rec.mu.Lock()
			rec.fields[r.URL.Path], rec.files[r.URL.Path] = fields, parts
			rec.mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(upstream.Close)
	return rec, upstream.URL
}

// sent is the last POST to path: its fields and its file parts.
func (r *sentRadiance) sent(path string) (map[string]json.RawMessage, map[string][]byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.fields[path], r.files[path]
}

func TestKeyframesWithReferencesReachRadiance(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var gotFields map[string]string
	var gotParts map[string][]byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"object":"list","data":[{"id":"h3-long","object":"model","state":"resident","metadata":{"family_name":"minimax_h3"},"capabilities":{"video_generation":true,"video_image_cond":false,"video_keyframes":true,"video_keyframes_with_refs":true,"video_max_ref_images":2,"video_guide_audio":true,"video_min_frames":124,"video_max_frames":345,"video_max_long_frames":1450,"video_frame_step":17,"video_fps_num":24,"video_fps_den":1}}]}`)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/videos":
			if err := r.ParseMultipartForm(32 << 20); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			fields, parts := map[string]string{}, map[string][]byte{}
			for k, v := range r.MultipartForm.Value {
				fields[k] = v[0]
			}
			for k, files := range r.MultipartForm.File {
				f, err := files[0].Open()
				if err != nil {
					http.Error(w, err.Error(), http.StatusInternalServerError)
					return
				}
				parts[k], _ = io.ReadAll(f)
				_ = f.Close()
			}
			mu.Lock()
			gotFields, gotParts = fields, parts
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"v-long","status":"completed","progress":100,"seconds":"14.00","size":"1344x768"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/v1/videos/v-long":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"v-long","status":"completed","progress":100,"seconds":"14.00","size":"1344x768"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/v1/videos/v-long/content":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = io.WriteString(w, "mp4")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	f := apitest.Studio(t, t.TempDir(), srv.URL)
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()

	pixel, _ := base64.StdEncoding.DecodeString(apitest.PNG)
	picture := func(marker string) (items.Media, []byte) {
		t.Helper()
		data := append(append([]byte{}, pixel...), marker...)
		item, err := f.Files.Ingest(t.Context(), marker, media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png",
			Model: radiancefake.ImageModel, Prompt: marker}, Body: io.NopCloser(bytes.NewReader(data))})
		if err != nil {
			t.Fatal(err)
		}
		return item, data
	}
	face, faceData := picture("face-long")
	ref, refData := picture("ref-long")

	// A length made in parts needs a text model to write them, which this Radiance lacks.
	tooLong := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/jobs",
		`{"kind":"video","model":"h3-long","request":{"prompt":"x","seconds":45}}`, nil, 400))
	if tooLong["field"] != "request.seconds" {
		t.Fatalf("expected request.seconds refusal of a clip nothing can write the parts of, got %v", tooLong)
	}

	events := apitest.Stream(t, f, "")
	job := apitest.ReadJSON[jobs.Job](t, apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":"h3-long","request":{"prompt":"walk through town","seconds":14,"references":[{"id":%d,"role":"start"},{"id":%d,"role":"reference"}]}}`,
		face.ID, ref.ID), nil, 202))
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "job.failed" {
			t.Fatalf("job failed: %s", ev.Data)
		}
		return ev.Kind == "job.done" && strings.Contains(string(ev.Data), fmt.Sprintf(`"id":%d,`, job.ID))
	})
	mu.Lock()
	defer mu.Unlock()
	if gotFields["task"] != "ref2va" || gotFields["seconds"] != "14" {
		t.Fatalf("unexpected fields sent to Radiance: %v", gotFields)
	}
	if !bytes.Equal(gotParts["first_frame"], faceData) || !bytes.Equal(gotParts["ref_image_1"], refData) {
		t.Fatalf("unexpected file parts sent to Radiance: %d parts", len(gotParts))
	}
}
