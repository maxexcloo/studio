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

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

func TestReferenceRolesReachRadianceOrAreRefused(t *testing.T) {
	fakeFFmpeg(t)
	var mu sync.Mutex
	// sent holds each POST's fields as JSON and, for a multipart form, its file parts' bytes.
	sent := map[string]map[string]json.RawMessage{}
	files := map[string]map[string][]byte{}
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
			mu.Lock()
			sent[r.URL.Path], files[r.URL.Path] = fields, parts
			mu.Unlock()
			r.Body = io.NopCloser(bytes.NewReader(body))
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	// Listing the models records their cards, which say how each takes references.
	request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	pixel, _ := base64.StdEncoding.DecodeString(png)
	// picture stores a distinct image, the pixel with a marker after its end.
	picture := func(marker string) (store.Media, []byte) {
		t.Helper()
		data := append(append([]byte{}, pixel...), marker...)
		item, err := f.files.Ingest(t.Context(), marker, media.Input{Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png",
			Model: radiancefake.ImageModel, Prompt: marker, Params: json.RawMessage(`{}`)}, Body: io.NopCloser(bytes.NewReader(data))})
		if err != nil {
			t.Fatal(err)
		}
		return item, data
	}
	face, faceData := picture("face")
	street, streetData := picture("street")
	events := stream(t, f, "")
	run := func(kind, model string, references ...string) int64 {
		t.Helper()
		job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":%q,"model":%q,"request":{"prompt":"x","referenceIds":[%s]}}`, kind, model, strings.Join(references, ",")), nil, 202))
		until(t, events, func(ev event) bool {
			if ev.kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.data)
			}
			return ev.kind == "job.done" && strings.Contains(string(ev.data), fmt.Sprintf(`"id":%d,`, job.ID))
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
	mu.Lock()
	_ = json.Unmarshal(sent["/v1/images/edits"]["images"], &images)
	_, leaked := sent["/v1/images/edits"]["referenceIds"]
	mu.Unlock()
	if len(images) != 1 || !dataURL(images[0]) || leaked {
		t.Fatalf("an image reference did not reach Radiance's edit pictures alone: %s", images)
	}
	done, err := f.db.Job(t.Context(), 1, edit)
	if err != nil {
		t.Fatal(err)
	}
	result, err := f.db.Media(t.Context(), 1, done.ResultIDs[0])
	if err != nil {
		t.Fatal(err)
	}
	var recorded struct{ ReferenceIDs []int64 }
	if _ = json.Unmarshal(result.Params, &recorded); !slices.Equal(recorded.ReferenceIDs, []int64{face.ID}) {
		t.Fatalf("the result should record its references: %s", result.Params)
	}

	run("video", radiancefake.VideoModel, reference(face.ID, "start"))
	mu.Lock()
	first, parts := sent["/v1/videos"]["input_reference"], len(files["/v1/videos"])
	mu.Unlock()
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
		mu.Lock()
		got, fields := files["/v1/videos"], sent["/v1/videos"]
		mu.Unlock()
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
	job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
		`{"kind":"video","model":%q,"request":{"prompt":"x","referenceIds":[%s]}}`, radiancefake.FramesVideoModel, reference(street.ID, "end")), nil, 202))
	if stored := requestOf(t, f, job.ID); string(stored["referenceIds"]) != fmt.Sprintf("[%d]", street.ID) || string(stored["referenceRoles"]) != `["end"]` {
		t.Fatalf("the job stored its references as %s %s", stored["referenceIds"], stored["referenceRoles"])
	}

	for _, refused := range []struct{ kind, model, references string }{
		{"image", radiancefake.ImageModel, `{"id":%d,"role":"style"}`},
		{"image", radiancefake.ImageModel, `{"id":%d,"strength":0.8}`},
		{"image", radiancefake.ImageModel, `{"id":%d,"weight":0.8}`},
		{"video", radiancefake.VideoModel, `{"id":%d,"role":"end"}`},
		{"video", radiancefake.VideoModel, `{"id":%d,"role":"reference"}`},
		{"video", radiancefake.VideoModel, `%d,{"id":%[1]d,"role":"start"}`},
		{"video", radiancefake.FramesVideoModel, `{"id":%d,"role":"start"},{"id":%[1]d,"role":"reference"}`},
		{"video", radiancefake.FramesVideoModel, `{"id":%d,"role":"reference"},{"id":%[1]d,"role":"reference"},{"id":%[1]d,"role":"reference"}`},
		{"video", radiancefake.FramesVideoModel, `{"id":%d,"role":"style"}`},
	} {
		references := fmt.Sprintf(refused.references, face.ID)
		problem := readJSON[map[string]string](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":%q,"model":%q,"request":{"prompt":"x","referenceIds":[%s]}}`, refused.kind, refused.model, references), nil, 400))
		if problem["field"] != "request.referenceIds" {
			t.Fatalf("%s references %s were not refused on their field: %v", refused.kind, references, problem)
		}
	}
}

func TestPoolReferencesGoToItsRefsMember(t *testing.T) {
	fakeFFmpeg(t)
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
	f := studio(t, t.TempDir(), upstream.URL)
	request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	pixel, _ := base64.StdEncoding.DecodeString(png)
	item, err := f.files.Ingest(t.Context(), "pool", media.Input{Record: store.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Model: radiancefake.PoolModel, Prompt: "pool", Params: json.RawMessage(`{}`)}, Body: io.NopCloser(bytes.NewReader(pixel))})
	if err != nil {
		t.Fatal(err)
	}
	events := stream(t, f, "")
	for _, test := range []struct {
		count int
		want  string
	}{{2, radiancefake.PoolModel}, {4, radiancefake.PoolRefs}} {
		references := strings.TrimSuffix(strings.Repeat(fmt.Sprintf("%d,", item.ID), test.count), ",")
		job := readJSON[store.Job](t, request(t, f, "POST", "/api/jobs", fmt.Sprintf(
			`{"kind":"image","model":%q,"request":{"prompt":"x","referenceIds":[%s]}}`, radiancefake.PoolModel, references), nil, 202))
		until(t, events, func(ev event) bool {
			if ev.kind == "job.failed" {
				t.Fatalf("job failed: %s", ev.data)
			}
			return ev.kind == "job.done" && strings.Contains(string(ev.data), fmt.Sprintf(`"id":%d,`, job.ID))
		})
		mu.Lock()
		got := model
		mu.Unlock()
		if got != test.want {
			t.Fatalf("%d references went to %q, want %q", test.count, got, test.want)
		}
		done, err := f.db.Job(t.Context(), 1, job.ID)
		if err != nil || done.Model != radiancefake.PoolModel {
			t.Fatalf("the job should keep the pool as its model: %v %q", err, done.Model)
		}
	}
}
