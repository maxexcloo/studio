package mediafiles_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestVideoDownloadsAsGIF(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	item := apitest.MadeImage(t, f, apitest.Stream(t, f, ""))
	path := fmt.Sprintf("/api/media/%d/gif", item)
	apitest.Request(t, f, "GET", path, "", nil, 422).Body.Close()

	apitest.Exec(t, f, `UPDATE media SET kind = 'video', mime = 'video/mp4', source_metadata = '{"fileName":"gum tree.mp4"}' WHERE id = ?`, item)
	res := apitest.Request(t, f, "GET", path, "", nil, 200)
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
	apitest.Request(t, f, "GET", path, "", nil, 500).Body.Close()
}

func TestExportPacksUpscaledCopies(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	events := apitest.Stream(t, f, "")
	upscaled, plain := apitest.MadeImage(t, f, events), apitest.MadeImage(t, f, events)
	apitest.Request(t, f, "POST", "/api/jobs", fmt.Sprintf(`{"kind":"upscale","model":%q,"parentId":%d,"request":{}}`, radiancefake.RestorationModel, upscaled), nil, 202).Body.Close()
	upscale := apitest.DoneResult(t, events)
	read := func(res *http.Response) []byte {
		t.Helper()
		data, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	raw := read(apitest.Request(t, f, "GET", fmt.Sprintf("/api/gallery/export?ids=%d,%d&upscaled=true", upscaled, plain), "", nil, 200))
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	packed := map[string][]byte{}
	for _, entry := range z.File {
		if entry.Name != "manifest.json" && entry.Modified.Year() < 2026 {
			t.Fatalf("entry %s is undated: %v", entry.Name, entry.Modified)
		}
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
		want := read(apitest.Request(t, f, "GET", fmt.Sprintf("/api/media/%d/file", id), "", nil, 200))
		if got := packed[fmt.Sprintf("studio-%d.png", id)]; len(got) == 0 || !bytes.Equal(got, want) {
			t.Fatalf("archive entries %v miss media %d", z.File, id)
		}
	}
	// The whole gallery follows Show Upscale the same way.
	if got := exported(t, f, "/api/gallery/export?kind=image&upscaled=true"); !slices.Equal(got, []int64{plain, upscale}) {
		t.Fatalf("gallery export packed %v, want %v", got, []int64{plain, upscale})
	}
}

// exported reads a ZIP export's manifest, checks each listed item has its file, and returns the IDs.
func exported(t *testing.T, f apitest.Fixture, path string) []int64 {
	t.Helper()
	res := apitest.Request(t, f, "GET", path, "", nil, 200)
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(z.File) == 0 || z.File[0].Name != "manifest.json" {
		t.Fatalf("archive: %v", err)
	}
	manifest, err := z.File[0].Open()
	if err != nil {
		t.Fatal(err)
	}
	var items []struct{ ID int64 }
	if err := json.NewDecoder(manifest).Decode(&items); err != nil {
		t.Fatal(err)
	}
	if len(z.File) != len(items)+1 {
		t.Fatalf("%d files for %d items", len(z.File)-1, len(items))
	}
	ids := make([]int64, len(items))
	for i, item := range items {
		ids[i] = item.ID
	}
	return ids
}

// A whole-gallery export takes every item the filter matches, however many, a page at a time.
func TestExportStreamsTheFilteredGallery(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	var matching []apitest.FixtureItem
	// More than a page, sharing creation times across the page boundary.
	for i := range 205 {
		matching = append(matching, apitest.FixtureItem{Kind: "image", Prompt: "A pebble", Params: "{}", Width: 64, Height: 64, Created: int64(1000 + i/2)})
	}
	want := apitest.AddItems(t, f, matching)
	apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "A shell", Params: "{}", Width: 64, Height: 64, Created: 1000}, {Kind: "video", Prompt: "A pebble", Params: "{}", Width: 64, Height: 64, Created: 1000}})
	res := apitest.Request(t, f, "GET", "/api/gallery/export?kind=image&q=pebble", "", nil, 200)
	res.Body.Close()
	if name := fmt.Sprintf(`attachment; filename="Studio Images %s.zip"`, time.Now().Format(time.DateOnly)); res.Header.Get("Content-Disposition") != name {
		t.Fatalf("archive name: %q", res.Header.Get("Content-Disposition"))
	}
	got := exported(t, f, "/api/gallery/export?kind=image&q=pebble")
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("exported %d items, want the %d matching", len(got), len(want))
	}
	apitest.Request(t, f, "GET", "/api/gallery/export?kind=image&upscaled=maybe", "", nil, 400).Body.Close()
}

// A selection past what a request may name exports as one archive: its query, up to its highest
// ID, less what was unselected.
func TestExportPacksAQuerySelection(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	var matching []apitest.FixtureItem
	for range 103 {
		matching = append(matching, apitest.FixtureItem{Kind: "image", Prompt: "A pebble", Params: "{}", Width: 64, Height: 64, Created: 1000})
	}
	ids := apitest.AddItems(t, f, matching)
	apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image", Prompt: "A shell", Params: "{}", Width: 64, Height: 64, Created: 1000}})
	// The newest match arrived after Select All, and one was unselected.
	last, dropped, want := ids[len(ids)-2], ids[0], ids[1:len(ids)-1]
	selection := url.Values{"query": {"kind=image&q=pebble"}, "upTo": {fmt.Sprint(last)}, "except": {fmt.Sprint(dropped)}}
	got := exported(t, f, "/api/gallery/export?"+selection.Encode())
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("exported %d items, want the %d selected", len(got), len(want))
	}
	apitest.Request(t, f, "GET", "/api/gallery/export?query=kind%3Dimage&except=x", "", nil, 400).Body.Close()
}
