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
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestModelFileDownloads(t *testing.T) {
	t.Parallel()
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
		case "/api/v1/models/42":
			io.WriteString(w, `{"id":42,"name":"Fixture","type":"LORA","nsfw":false,"modelVersions":[{"id":38,"files":[{"name":"fixture.safetensors","type":"Model"}]}]}`)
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
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {loras}, "models": {t.TempDir()}},
		Sources:     []agent.Source{{Origin: upstream.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close() })

	plugins := map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "library": library.Plugin{}}
	flags := map[string]config.Plugin{
		"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL + "/api/v1", "api-key-env": "STUDIO_TEST_CIVITAI"}}}

	unavailable := apitest.PluginStudio(t, "http://127.0.0.1:1", plugins, flags)
	apitest.Request(t, unavailable, "GET", "/api/library/files", "", nil, 503).Body.Close()
	apitest.Request(t, unavailable, "GET", "/api/library/downloads", "", nil, 503).Body.Close()
	apitest.Request(t, unavailable, "POST", "/api/library/files", `{"url":"`+upstream.URL+`/x","directory":"loras"}`, nil, 503).Body.Close()
	apitest.Request(t, unavailable, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 503).Body.Close()

	f := apitest.PluginStudio(t, "http://127.0.0.1:1", plugins, flags, func(s *plugin.Services) {
		s.Agent = agent.NewClient(api.URL, "fixture-key")
	})
	events := apitest.Stream(t, f, "")
	done := func(name string) agent.Download {
		t.Helper()
		ev := apitest.Until(t, events, func(ev apitest.Event) bool {
			return ev.Kind == "library.download" && bytes.Contains(ev.Data, []byte(`"state":"done"`)) &&
				bytes.Contains(ev.Data, []byte(`"name":"`+name+`"`))
		})
		var d agent.Download
		if err := json.Unmarshal(ev.Data, &d); err != nil {
			t.Fatal(err)
		}
		return d
	}

	installed := apitest.ReadJSON[agent.Download](t, apitest.Request(t, f, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 202))
	if installed.Name != "fixture.safetensors" || installed.Directory != "loras" || installed.SHA256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("installed the wrong file: %+v", installed)
	}
	if d := done("fixture.safetensors"); !d.Verified {
		t.Fatalf("Civitai's checksum was not checked: %+v", d)
	}
	if data, err := os.ReadFile(filepath.Join(loras, "fixture.safetensors")); err != nil || string(data) != weights {
		t.Fatalf("LoRA not installed: %v", err)
	}
	apitest.Request(t, f, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 409).Body.Close()
	apitest.Request(t, f, "POST", "/api/plugins/civitai/model-versions/39/install", "", nil, 400).Body.Close()
	// Library's one way in hands a Civitai link to the same install, by version.
	apitest.Request(t, f, "POST", "/api/library/install", `{"link":"https://civitai.com/models/7?modelVersionId=38"}`, nil, 409).Body.Close()
	apitest.Request(t, f, "POST", "/api/library/install", `{"link":"https://civitai.com/api/download/models/39"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/library/install", `{"link":"https://example.com/x.safetensors"}`, nil, 400).Body.Close()

	link := `{"url":"` + upstream.URL + `/org/repo/resolve/main/other.safetensors","directory":"loras"}`
	apitest.Request(t, f, "POST", "/api/library/files", link, nil, 202).Body.Close()
	done("other.safetensors")
	apitest.Request(t, f, "POST", "/api/library/files", `{"url":"http://example.com/x.safetensors","directory":"loras"}`, nil, 400).Body.Close()
	apitest.Request(t, f, "POST", "/api/library/files", `{"url":"`+upstream.URL+`/x","directory":"loras","name":"../x.safetensors"}`, nil, 400).Body.Close()

	listing := apitest.ReadJSON[agent.Listing](t, apitest.Request(t, f, "GET", "/api/library/files", "", nil, 200))
	if len(listing.Files) != 2 || len(listing.Downloads) != 2 {
		t.Fatalf("unexpected listing: %+v", listing)
	}
	if downloads := apitest.ReadJSON[agent.Listing](t, apitest.Request(t, f, "GET", "/api/library/downloads", "", nil, 200)); len(downloads.Downloads) != 2 || downloads.Files != nil {
		t.Fatalf("unexpected downloads: %+v", downloads)
	}
	// A Civitai install keeps what Civitai says of the LoRA beside it.
	if !slices.ContainsFunc(listing.Files, func(file agent.File) bool { return bytes.Contains(file.Metadata, []byte(`"modelId":`)) }) {
		t.Fatalf("no metadata beside the installed LoRA: %+v", listing.Files)
	}
	uploaded := apitest.ReadJSON[agent.File](t, apitest.Request(t, f, "PUT", "/api/library/files/loras/uploaded.safetensors", weights, nil, 201))
	if data, err := os.ReadFile(filepath.Join(loras, "uploaded.safetensors")); err != nil || string(data) != weights || uploaded.Size != int64(len(weights)) {
		t.Fatalf("upload not stored: %+v %v", uploaded, err)
	}
	apitest.Request(t, f, "PUT", "/api/library/files/loras/uploaded.safetensors", weights, nil, 409).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/loras/other", `{"name":"Other","version":1,"data":{"strength":0.7}}`, nil, 200).Body.Close()
	moved := apitest.ReadJSON[agent.File](t, apitest.Request(t, f, "PATCH", "/api/library/files/loras/other.safetensors", `{"name":"styles/other.safetensors"}`, nil, 200))
	// The record follows its file, keeping the old name as an alias.
	var record string
	if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT group_concat(id || ' ' || data) FROM library_items WHERE kind='loras' AND name='Other'").Scan(&record)
	}); err != nil || !strings.HasPrefix(record, "styles/other ") || !strings.Contains(record, `"aliases":["other"]`) {
		t.Fatalf("renamed LoRA's record: %q %v", record, err)
	}
	apitest.EventOf(t, events, "library.file.removed")
	read := apitest.ReadJSON[map[string]string](t, apitest.Request(t, f, "POST", "/api/library/checksums", `{"directory":"loras","name":"`+moved.Name+`"}`, nil, 200))
	if read["sha256"] != hex.EncodeToString(sum[:]) {
		t.Fatalf("checksum %v", read)
	}
	apitest.Request(t, f, "DELETE", "/api/library/files/loras/styles/other.safetensors", "", nil, 200).Body.Close()
	apitest.EventOf(t, events, "library.file.removed")
	apitest.Request(t, f, "DELETE", "/api/library/files/loras/styles/other.safetensors", "", nil, 404).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/library/downloads/"+installed.ID, "", nil, 200).Body.Close()

	err = f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE accounts SET role='user', group_id='user'")
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	apitest.Request(t, f, "GET", "/api/library/files", "", nil, 403).Body.Close()
	apitest.Request(t, f, "POST", "/api/library/files", link, nil, 403).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/library/files/loras/fixture.safetensors", "", nil, 403).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/files/loras/denied.safetensors", weights, nil, 403).Body.Close()
	apitest.Request(t, f, "GET", "/api/library/fleet", "", nil, 403).Body.Close()
	apitest.Request(t, f, "POST", "/api/plugins/civitai/model-versions/38/install", "", nil, 403).Body.Close()
}

func TestLibraryListsInstalledLoras(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	models := t.TempDir()
	// The fake fleet names fixture-video's file; the others match by their stems.
	for _, name := range []string{"fixture-image.rad", "fixture-video-frames.rad", "fixture-video-weights-v4.rad"} {
		if err := os.WriteFile(filepath.Join(models, name), []byte("weights"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {loras}, "models": {models}}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close(); upstream.Close() })
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}},
		map[string]config.Plugin{}, func(s *plugin.Services) {
			s.Agent = agent.NewClient(api.URL, "fixture-key")
		})
	for id, name := range map[string]string{"styled": "Styled Look", "absent": "Absent"} {
		apitest.Request(t, f, "PUT", "/api/library/items/loras/"+id, `{"name":"`+name+`","description":"About it","data":{"family":"flux"}}`, nil, 201).Body.Close()
	}
	// Put there once Studio has looked for files to record, which it next does in an hour.
	time.Sleep(200 * time.Millisecond)
	for _, name := range []string{"canon_krea2.safetensors", "styled.safetensors"} {
		if err := os.WriteFile(filepath.Join(loras, name), []byte("weights"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	list := apitest.ReadJSON[struct{ Items []records.Entry }](t, apitest.Request(t, f, "GET", "/api/library/items/loras", "", nil, 200))
	got := []string{}
	for _, e := range list.Items {
		got = append(got, fmt.Sprintf("%s=%s v%d installed:%v", e.ID, e.Name, e.Version, e.Installed != nil && *e.Installed))
	}
	want := []string{"absent=Absent v1 installed:false", "canon_krea2=Canon KREA2 v0 installed:true", "styled=Styled Look v1 installed:true"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("listed %v, want %v", got, want)
	}

	apitest.Request(t, f, "PUT", "/api/library/items/models/fixture-image", `{"name":"Gum Image","data":{"kind":"image"}}`, nil, 201).Body.Close()
	apitest.Request(t, f, "PUT", "/api/library/items/models/fixture-video", `{"name":"Fixture Video","data":{"kind":"video"}}`, nil, 201).Body.Close()
	// fixture-video-frames has no record, so its type comes from the card Studio last saw; a model
	// file's family is only ever its card's.
	// Each model carries the Library record's name, else its ID read as words.
	named := map[string]string{}
	for _, m := range apitest.ReadJSON[struct{ Data []struct{ ID, Name string } }](t, apitest.Request(t, f, "GET", "/api/models", "", nil, 200)).Data {
		named[m.ID] = m.Name
	}
	if named["fixture-image"] != "Gum Image" || named["fixture-video-frames"] != "Fixture Video Frames" {
		t.Fatalf("model names: %v", named)
	}
	files := apitest.ReadJSON[agent.Listing](t, apitest.Request(t, f, "GET", "/api/library/files", "", nil, 200))
	got = nil
	for _, file := range files.Files {
		got = append(got, fmt.Sprintf("%s/%s %s %s", file.Directory, file.Name, file.Type, file.Family))
	}
	want = []string{"loras/canon_krea2.safetensors lora ", "loras/styled.safetensors lora flux", "models/fixture-image.rad image SDXL",
		"models/fixture-video-frames.rad video LTX-2", "models/fixture-video-weights-v4.rad video "}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("files %q, want %q", got, want)
	}
}

func TestCivitaiFindsInstalledLoraByHash(t *testing.T) {
	t.Parallel()
	const weights = "hashed LoRA weights"
	sum := sha256.Sum256([]byte(weights))
	hash := hex.EncodeToString(sum[:])
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/model-versions/by-hash/" + hash:
			io.WriteString(w, `{"id":38,"name":"v1","baseModel":"SDXL 1.0","trainedWords":["ink wash"],"modelId":42,"model":{"name":"Ink","type":"LORA","nsfw":false},
				"images":[{"url":"https://image.civitai.com/a.jpeg","nsfwLevel":1},{"url":"https://image.civitai.com/b.jpeg","nsfwLevel":16}],"files":[]}`)
		case "/api/v1/models/42":
			io.WriteString(w, `{"id":42,"name":"Ink","type":"LORA","description":"<p>Ink &amp; wash</p>","creator":{"username":"painter"},"allowNoCredit":false,"allowCommercialUse":[]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	for _, name := range []string{"ink.safetensors", "unknown.safetensors"} {
		content := weights
		if name == "unknown.safetensors" {
			content = "other weights"
		}
		if err := os.WriteFile(filepath.Join(loras, name), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {loras}, "models": {t.TempDir()}}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close() })
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL + "/api/v1", "api-key-env": "STUDIO_TEST_CIVITAI"}}},
		func(s *plugin.Services) { s.Agent = agent.NewClient(api.URL, "fixture-key") })
	// A list read just before the check, as an open Library's is, must not be answered again after it.
	apitest.Request(t, f, "GET", "/api/library/items/loras", "", nil, 200).Body.Close()
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/plugins/civitai/updates/check", "", nil, 202).Body.Close()
	apitest.EventOf(t, events, "civitai.updates.checked")
	list := apitest.ReadJSON[struct{ Items []records.Entry }](t, apitest.Request(t, f, "GET", "/api/library/items/loras", "", nil, 200))
	bySource := map[string]*records.Source{}
	for _, item := range list.Items {
		bySource[item.ID] = item.Source
	}
	got := bySource["ink"]
	if got == nil || got.Name != "Ink" || got.BaseModel != "SDXL 1.0" || got.Creator != "painter" || got.Description != "Ink & wash" ||
		got.Licence != "Credit Required · No Commercial Use" || !slices.Equal(got.TriggerWords, []string{"ink wash"}) ||
		!slices.Equal(got.Previews, []string{"https://image.civitai.com/a.jpeg"}) || got.URL != "https://civitai.com/models/42?modelVersionId=38" {
		t.Fatalf("Civitai's facts were not found by hash: %+v", got)
	}
	if bySource["unknown"] != nil {
		t.Fatalf("a file Civitai doesn't know got facts: %+v", bySource["unknown"])
	}
}

func TestCivitaiUpdateReplacesTheOldLora(t *testing.T) {
	t.Parallel()
	const weights = "fixture LoRA weights, version 12"
	sum := sha256.Sum256([]byte(weights))
	upstream := httptest.NewUnstartedServer(nil)
	upstream.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/model-versions/12":
			fmt.Fprintf(w, `{"id":12,"modelId":42,"model":{"name":"Fixture","type":"LORA","nsfw":false},"files":[
				{"id":2,"name":"fixture_v12.safetensors","type":"Model","primary":true,"downloadUrl":"http://%s/api/download/models/12","hashes":{"SHA256":"%X"}}]}`,
				r.Host, sum)
		case "/api/download/models/12":
			io.WriteString(w, weights)
		default:
			http.NotFound(w, r)
		}
	})
	upstream.Start()
	defer upstream.Close()
	ctx, cancel := context.WithCancel(context.Background())
	loras := t.TempDir()
	if err := os.WriteFile(filepath.Join(loras, "fixture_v11.safetensors"), []byte("version 11"), 0o600); err != nil {
		t.Fatal(err)
	}
	sidecar, err := agent.New(ctx, agent.Config{Key: "fixture-key", MaxBytes: 1 << 20,
		Directories: map[string][]string{"loras": {loras}, "models": {t.TempDir()}},
		Sources:     []agent.Source{{Origin: upstream.URL}}})
	if err != nil {
		t.Fatal(err)
	}
	api := httptest.NewServer(sidecar.Handler())
	t.Cleanup(func() { cancel(); sidecar.Wait(); api.Close() })
	f := apitest.PluginStudio(t, "http://127.0.0.1:1", map[string]plugin.Plugin{"civitai": civitai.Plugin{}, "library": library.Plugin{}},
		map[string]config.Plugin{
			"civitai": {Enabled: true, Settings: map[string]any{"url": upstream.URL + "/api/v1", "api-key-env": "STUDIO_TEST_CIVITAI"}}},
		func(s *plugin.Services) { s.Agent = agent.NewClient(api.URL, "fixture-key") })
	if err := records.Import(t.Context(), f.DB, []records.Entry{{Kind: "loras", ID: "fixture_v11", Name: "Fixture LoRA",
		Data: json.RawMessage(`{"modelId":42,"versionId":11,"strength":0.7,"aliases":["fixture_v10"]}`)}}); err != nil {
		t.Fatal(err)
	}
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "POST", "/api/plugins/civitai/model-versions/12/install?replaces=fixture_v11", "", nil, 202).Body.Close()
	apitest.Until(t, events, func(ev apitest.Event) bool {
		return ev.Kind == "library.download" && bytes.Contains(ev.Data, []byte(`"state":"done"`))
	})
	list := apitest.ReadJSON[struct{ Items []records.Entry }](t, apitest.Request(t, f, "GET", "/api/library/items/loras", "", nil, 200))
	var data struct {
		VersionID int64
		Strength  float64
		Aliases   []string
	}
	if len(list.Items) != 1 || list.Items[0].ID != "fixture_v12" || list.Items[0].Name != "Fixture LoRA" || list.Items[0].Version == 0 ||
		json.Unmarshal(list.Items[0].Data, &data) != nil || data.VersionID != 12 || data.Strength != 0.7 ||
		!slices.Equal(data.Aliases, []string{"fixture_v10", "fixture_v11"}) {
		t.Fatalf("the update did not take the old record's place: %+v", list.Items)
	}
	if _, err := os.Stat(filepath.Join(loras, "fixture_v11.safetensors")); !os.IsNotExist(err) {
		t.Fatalf("the old file stayed: %v", err)
	}
}
