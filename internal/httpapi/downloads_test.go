package httpapi_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/downloader"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestModelFileDownloads(t *testing.T) {
	t.Setenv("STUDIO_TEST_CIVITAI", "fixture-civitai")
	const weights = "fixture LoRA weights"
	sum := sha256.Sum256([]byte(weights))
	upstream := httptest.NewUnstartedServer(nil)
	upstream.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/model-versions/38":
			fmt.Fprintf(w, `{"id":38,"modelId":42,"model":{"name":"Fixture","type":"LORA","nsfw":false},"files":[
				{"id":1,"name":"fixture-pruned.safetensors","type":"Pruned Model"},
				{"id":2,"name":"fixture.safetensors","type":"Model","primary":true,"downloadUrl":"http://%s/api/download/models/38","hashes":{"SHA256":"%X"}}]}`,
				r.Host, sum)
		case "/api/v1/model-versions/39":
			io.WriteString(w, `{"id":39,"modelId":43,"model":{"name":"Checkpoint","type":"Checkpoint","nsfw":false}}`)
		case "/api/download/models/38", "/org/repo/resolve/main/other.safetensors":
			io.WriteString(w, weights)
		default:
			http.NotFound(w, r)
		}
	})
	upstream.Start()
	defer upstream.Close()
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	sidecar, err := downloader.New(ctx, downloader.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string]string{"loras": loras, "models": t.TempDir()},
		Sources:     []downloader.Source{{Origin: upstream.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close() })

	plugins := map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "library": library.Plugin{}}
	flags := map[string]config.Plugin{"library": {Enabled: true},
		"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL + "/api/v1", "api-token-env": "STUDIO_TEST_CIVITAI"}}}

	unavailable := pluginStudio(t, "http://127.0.0.1:1", plugins, flags)
	request(t, unavailable, "GET", "/api/plugins/library/files", "", nil, 503).Body.Close()
	request(t, unavailable, "POST", "/api/plugins/library/files", `{"url":"`+upstream.URL+`/x","directory":"loras"}`, nil, 503).Body.Close()
	request(t, unavailable, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 503).Body.Close()

	f := pluginStudio(t, "http://127.0.0.1:1", plugins, flags, func(s *plugin.Services) {
		s.Downloader = downloader.NewClient(api.URL, "fixture-key")
	})
	events := stream(t, f, "")
	done := func(name string) downloader.Download {
		t.Helper()
		ev := until(t, events, func(ev event) bool {
			return ev.kind == "library.download" && bytes.Contains(ev.data, []byte(`"state":"done"`)) &&
				bytes.Contains(ev.data, []byte(`"name":"`+name+`"`))
		})
		var d downloader.Download
		if err := json.Unmarshal(ev.data, &d); err != nil {
			t.Fatal(err)
		}
		return d
	}

	installed := readJSON[downloader.Download](t, request(t, f, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 202))
	if installed.Name != "fixture.safetensors" || installed.Directory != "loras" || installed.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("installed the wrong file: %+v", installed)
	}
	if d := done("fixture.safetensors"); !d.Verified {
		t.Fatalf("Civitai's checksum was not checked: %+v", d)
	}
	if data, err := os.ReadFile(filepath.Join(loras, "fixture.safetensors")); err != nil || string(data) != weights {
		t.Fatalf("LoRA not installed: %v", err)
	}
	request(t, f, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 409).Body.Close()
	imported := readJSON[struct{ ID string }](t, request(t, f, "POST", "/api/plugins/civitai/model-versions/38/import", "", nil, 201))
	list := readJSON[struct{ Items []library.Entry }](t, request(t, f, "GET", "/api/plugins/library/items/loras", "", nil, 200))
	if imported.ID != "fixture" || len(list.Items) != 1 || list.Items[0].ID != "fixture" || list.Items[0].Version != 1 || !*list.Items[0].Installed {
		t.Fatalf("Civitai import %q not matched to its installed file: %+v", imported.ID, list.Items)
	}
	request(t, f, "POST", "/api/plugins/civitai/model-versions/39/install", "", nil, 400).Body.Close()

	link := `{"url":"` + upstream.URL + `/org/repo/resolve/main/other.safetensors","directory":"loras"}`
	request(t, f, "POST", "/api/plugins/library/files", link, nil, 202).Body.Close()
	done("other.safetensors")
	request(t, f, "POST", "/api/plugins/library/files", `{"url":"https://example.com/x.safetensors","directory":"loras"}`, nil, 400).Body.Close()
	request(t, f, "POST", "/api/plugins/library/files", `{"url":"`+upstream.URL+`/x","directory":"loras","name":"../x.safetensors"}`, nil, 400).Body.Close()

	listing := readJSON[downloader.Listing](t, request(t, f, "GET", "/api/plugins/library/files", "", nil, 200))
	if len(listing.Files) != 2 || len(listing.Downloads) != 2 {
		t.Fatalf("unexpected listing: %+v", listing)
	}
	request(t, f, "DELETE", "/api/plugins/library/files/loras/other.safetensors", "", nil, 200).Body.Close()
	eventOf(t, events, "library.file.removed")
	request(t, f, "DELETE", "/api/plugins/library/files/loras/other.safetensors", "", nil, 404).Body.Close()
	request(t, f, "DELETE", "/api/plugins/library/downloads/"+installed.ID, "", nil, 200).Body.Close()

	err = f.db.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE accounts SET role='user', group_id='user'")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	request(t, f, "GET", "/api/plugins/library/files", "", nil, 403).Body.Close()
	request(t, f, "POST", "/api/plugins/library/files", link, nil, 403).Body.Close()
	request(t, f, "DELETE", "/api/plugins/library/files/loras/fixture.safetensors", "", nil, 403).Body.Close()
	request(t, f, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 403).Body.Close()
}

func TestLibraryListsInstalledLoras(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	for _, name := range []string{"canon_krea2.safetensors", "styled.safetensors"} {
		if err := os.WriteFile(filepath.Join(loras, name), []byte("weights"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	models := t.TempDir()
	// The fake fleet names fixture-video's file; the others match by their stems.
	for _, name := range []string{"fixture-image.rad", "fixture-video-frames.rad", "fixture-video-weights-v4.rad"} {
		if err := os.WriteFile(filepath.Join(models, name), []byte("weights"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sidecar, err := downloader.New(ctx, downloader.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string]string{"loras": loras, "models": models}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); upstream.Close() })
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}},
		map[string]config.Plugin{"library": {Enabled: true}}, func(s *plugin.Services) {
			s.Downloader = downloader.NewClient(api.URL, "fixture-key")
		})
	for id, name := range map[string]string{"styled": "Styled Look", "absent": "Absent"} {
		request(t, f, "PUT", "/api/plugins/library/items/loras/"+id, `{"name":"`+name+`","description":"About it","data":{"family":"flux"}}`, nil, 201).Body.Close()
	}

	list := readJSON[struct{ Items []library.Entry }](t, request(t, f, "GET", "/api/plugins/library/items/loras", "", nil, 200))
	got := []string{}
	for _, e := range list.Items {
		got = append(got, fmt.Sprintf("%s=%s v%d installed:%v", e.ID, e.Name, e.Version, e.Installed != nil && *e.Installed))
	}
	want := []string{"absent=Absent v1 installed:false", "canon_krea2=Canon KREA2 v0 installed:true", "styled=Styled Look v1 installed:true"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("listed %v, want %v", got, want)
	}

	request(t, f, "PUT", "/api/plugins/library/items/models/fixture-image", `{"name":"Gum Image","data":{"kind":"image","family":"sdxl"}}`, nil, 201).Body.Close()
	request(t, f, "PUT", "/api/plugins/library/items/models/fixture-video", `{"name":"Fixture Video","data":{"kind":"video","family":"ltx"}}`, nil, 201).Body.Close()
	// fixture-video-frames has no record, so its type comes from the card Studio last saw.
	// Each model carries the Library record's name, else its ID read as words.
	named := map[string]string{}
	for _, m := range readJSON[struct{ Data []struct{ ID, Name string } }](t, request(t, f, "GET", "/api/models", "", nil, 200)).Data {
		named[m.ID] = m.Name
	}
	if named["fixture-image"] != "Gum Image" || named["fixture-video-frames"] != "Fixture Video Frames" {
		t.Fatalf("model names: %v", named)
	}
	files := readJSON[downloader.Listing](t, request(t, f, "GET", "/api/plugins/library/files", "", nil, 200))
	got = nil
	for _, file := range files.Files {
		got = append(got, fmt.Sprintf("%s/%s %s %s", file.Directory, file.Name, file.Type, file.Family))
	}
	want = []string{"loras/canon_krea2.safetensors lora ", "loras/styled.safetensors lora flux", "models/fixture-image.rad image sdxl",
		"models/fixture-video-frames.rad video ", "models/fixture-video-weights-v4.rad video ltx"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("files %q, want %q", got, want)
	}
}

func TestColdModelLorasComeFromTheLoraDir(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	for _, name := range []string{"flux_look.safetensors", "sdxl_look.safetensors", "unrecorded.safetensors"} {
		if err := os.WriteFile(filepath.Join(loras, name), []byte("weights"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sidecar, err := downloader.New(ctx, downloader.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string]string{"loras": loras, "models": t.TempDir()}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	fake := radiancefake.New()
	var asked []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/loras" {
			asked = append(asked, r.URL.Query().Get("model"))
		}
		fake.ServeHTTP(w, r)
	}))
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); upstream.Close() })
	f := pluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}},
		map[string]config.Plugin{"library": {Enabled: true}}, func(s *plugin.Services) {
			s.Downloader = downloader.NewClient(api.URL, "fixture-key")
		})
	for id, family := range map[string]string{"flux_look": "flux", "sdxl_look": "sdxl"} {
		request(t, f, "PUT", "/api/plugins/library/items/loras/"+id, `{"name":"Look","data":{"family":"`+family+`"}}`, nil, 201).Body.Close()
	}
	list := func(model string) string {
		t.Helper()
		got := readJSON[struct{ Data []struct{ ID string } }](t, request(t, f, "GET", "/api/plugins/library/loras?model="+model, "", nil, 200))
		return fmt.Sprint(got.Data)
	}
	if got := list(radiancefake.ColdModel); got != "[]" {
		t.Fatalf("a cold model of no known family offers LoRAs: %s", got)
	}
	request(t, f, "PUT", "/api/plugins/library/items/models/"+radiancefake.ColdModel, `{"name":"Cold","data":{"kind":"image","family":"sdxl"}}`, nil, 201).Body.Close()
	if got := list(radiancefake.ColdModel); got != "[{sdxl_look} {unrecorded}]" || len(asked) != 0 {
		t.Fatalf("a cold model's LoRAs: %s, asked Radiance for %v", got, asked)
	}
	if got := list(radiancefake.ImageModel); got != "[{"+radiancefake.Adapter+"}]" || fmt.Sprint(asked) != "["+radiancefake.ImageModel+"]" {
		t.Fatalf("a resident model's LoRAs: %s, asked Radiance for %v", got, asked)
	}
}
