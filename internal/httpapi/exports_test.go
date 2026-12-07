package httpapi_test

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestVideoDownloadsAsGIF(t *testing.T) {
	fakeFFmpeg(t)
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	item := madeImage(t, f, stream(t, f, ""))
	path := fmt.Sprintf("/api/media/%d/gif", item)
	request(t, f, "GET", path, "", nil, 422).Body.Close()

	exec(t, f, `UPDATE media SET kind = 'video', mime = 'video/mp4', params = '{"fileName":"gum tree.mp4"}' WHERE id = ?`, item)
	res := request(t, f, "GET", path, "", nil, 200)
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || res.Header.Get("Content-Type") != "image/gif" ||
		res.Header.Get("Content-Disposition") != `attachment; filename="gum tree.gif"` || string(body) != "fixture thumb" {
		t.Fatalf("GIF download: %v %v %q", res.Header, err, body)
	}
	// ffmpeg failing is Studio's fault, not the clip's.
	broken := t.TempDir()
	if err := os.WriteFile(filepath.Join(broken, "ffmpeg"), []byte("#!/bin/sh\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", broken+string(os.PathListSeparator)+os.Getenv("PATH"))
	request(t, f, "GET", path, "", nil, 500).Body.Close()
}

func TestExportPacksUpscaledCopies(t *testing.T) {
	fakeFFmpeg(t)
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	events := stream(t, f, "")
	upscaled, plain := madeImage(t, f, events), madeImage(t, f, events)
	request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.RestorationModel, upscaled), nil, 202).Body.Close()
	upscale := doneResult(t, events)
	read := func(res *http.Response) []byte {
		t.Helper()
		data, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	raw := read(request(t, f, "POST", "/api/gallery/export", fmt.Sprintf(`{"ids":[%d,%d],"upscaled":true}`, upscaled, plain), nil, 200))
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	packed := map[string][]byte{}
	for _, entry := range z.File {
		file, err := entry.Open()
		if err != nil {
			t.Fatal(err)
		}
		packed[entry.Name] = read(&http.Response{Body: file})
	}
	if len(packed) != 3 {
		t.Fatalf("archive entries: %v", z.File)
	}
	for _, id := range []int64{upscale, plain} {
		want := read(request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", id), "", nil, 200))
		if got := packed[fmt.Sprintf("%d.png", id)]; len(got) == 0 || !bytes.Equal(got, want) {
			t.Fatalf("archive entries %v miss media %d", z.File, id)
		}
	}
}
