package main

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/legacy"
	"github.com/maxexcloo/studio/internal/store"
)

func TestImportLegacyFixture(t *testing.T) {
	ctx := t.Context()
	from := t.TempDir()
	to := filepath.Join(t.TempDir(), "next")
	legacyFixture(t, from)
	source, err := sql.Open("sqlite", filepath.Join(from, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.ExecContext(ctx, `
		UPDATE studio_documents SET value=json_insert(value,'$.accounts[#]',json('{"id":"guest","username":"Guest","accessProfileId":"gone"}')) WHERE name='accounts';
		INSERT INTO studio_gallery VALUES ('invalid','{');
		CREATE TABLE studio_mcp_links (id TEXT PRIMARY KEY,key TEXT NOT NULL,value TEXT NOT NULL);
		INSERT INTO studio_mcp_links VALUES ('BaseLink01','k','{"audience":"https://studio.example","owner":"owner","item":"base"}');
	`); err != nil {
		t.Fatal(err)
	}
	source.Close()
	var out, progress bytes.Buffer
	if err := importLegacy(ctx, "", []string{"--from", from, "--dry-run"}, &out, &progress); err != nil {
		t.Fatal(err)
	}
	want := `Dry run: 2 accounts, 1 groups, 2 media, 2 skipped, 1 verdicts, 1 saved views, 1 share links, 1 lineage links, 3 history records
Gallery rows: 4 (0 unfinished)
Mismatches: 2
- invalid gallery record: 1 (invalid)
- media file missing: 1 (missing)
Info:
- account has no matching group: 1
- account requires OIDC linking: 1`
	if strings.TrimSpace(out.String()) != want {
		t.Fatalf("unexpected dry run: %s", out.String())
	}
	t.Log(strings.TrimSpace(out.String()))
	if _, err := os.Stat(to); !os.IsNotExist(err) {
		t.Fatal("dry run touched destination")
	}

	config := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(config, []byte(fmt.Sprintf("data-dir: %q\n", to)), 0o600); err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte("#!/bin/sh\nfor path do :; done\nprintf 'test derivative' > \"$path\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	original, err := os.Stat(filepath.Join(from, "media", "studio", "synthetic.png"))
	if err != nil {
		t.Fatal(err)
	}
	imported := strings.Replace(want, "\n", fmt.Sprintf("\nCopied: 1 originals, %d bytes\n", original.Size()), 1)
	run := func() {
		t.Helper()
		out.Reset()
		if err := importLegacy(ctx, config, []string{"--from", from}, &out, &progress); err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(out.String()) != strings.Replace(imported, "Dry run", "Import", 1) {
			t.Fatalf("unexpected import: %s", out.String())
		}
	}
	run()
	db, err := store.Open(ctx, filepath.Join(to, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	account, err := db.SignIn(ctx, "https://id.example owner", "Provider Display Name", false)
	if err != nil || account.Role != store.Administrator || account.Name != "Owner" || account.Access.Features["loras"] {
		t.Fatalf("account mapping: %+v %v", account, err)
	}
	items, err := db.Gallery(ctx, account.ID, store.GalleryFilter{Sort: "oldest", Set: "legacy:set:collection"}, nil, 10)
	if err != nil || len(items) != 2 {
		t.Fatalf("imported items: %v %v", items, err)
	}
	base, child := items[0], items[1]
	if child.ParentID == nil || *child.ParentID != base.ID || base.Verdict != "like" || base.Title != "Base Artwork" ||
		base.Notes != "By the creek" || base.Origin != "import" || base.OriginRef == "" || child.Origin != "upload" || base.SetID != child.SetID || base.Path != child.Path ||
		!strings.Contains(string(base.Params), `"seed":42`) {
		t.Fatalf("unexpected import metadata: %+v %+v", base, child)
	}
	for _, name := range []string{base.Path, base.Path + ".webp"} {
		if _, err := os.Stat(filepath.Join(to, "studio", name)); err != nil {
			t.Fatal(err)
		}
	}
	if shared, err := db.SharedMedia(ctx, "BaseLink01"); err != nil || shared.ID != base.ID {
		t.Fatalf("result link share: %+v %v", shared, err)
	}
	views, err := db.Views(ctx, account.ID)
	if err != nil || len(views) != 1 || !strings.Contains(string(views[0].Filters), `"models":["fixture"]`) {
		t.Fatalf("views: %+v %v", views, err)
	}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		var n int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM legacy_import_records").Scan(&n); err != nil {
			return err
		}
		if n != 3 {
			t.Fatalf("history count = %d", n)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	localVerdict := "dislike"
	if _, err := db.Verdict(ctx, account.ID, base.ID, &localVerdict); err != nil {
		t.Fatal(err)
	}
	source, err = sql.Open("sqlite", filepath.Join(from, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.ExecContext(ctx, `UPDATE studio_gallery SET value=json_set(value,'$.resultMetadata.title','Updated Artwork') WHERE key='base'`); err != nil {
		t.Fatal(err)
	}
	source.Close()
	run()
	items, err = db.Gallery(ctx, account.ID, store.GalleryFilter{Search: "Updated", Sort: "oldest"}, nil, 10)
	if err != nil || len(items) != 1 || items[0].ID != base.ID || items[0].Title != "Updated Artwork" || items[0].Verdict != localVerdict {
		t.Fatalf("rerun did not update in place: %+v %v", items, err)
	}
}

func legacyFixture(t *testing.T, dir string) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(context.Background(), `
		CREATE TABLE studio_documents (name TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE studio_gallery (key TEXT PRIMARY KEY,value TEXT NOT NULL);
		INSERT INTO studio_documents VALUES
		('accounts','{"accounts":[{"id":"owner","username":"Owner","role":"administrator","oidc":{"issuer":"https://id.example","subject":"owner"}}],"profiles":{"user":{"id":"user","name":"User","allModels":true}}}'),
		('preferences:owner','{"loras":false,"galleryViews":[{"id":"river","name":"River","search":"gum","sort":"oldest","filters":{"model":["fixture"],"rating":"liked"}}]}'),
		('dream:owner','{"history":[{"choice":"keep"}]}'),
		('taste:owner','{"positive":["creek"]}');
		INSERT INTO studio_gallery VALUES
		('base','{"id":"base","jobId":"one","ownerId":"owner","type":"image","status":"done","uploaded":true,"source":{"url":"https://source.example/image"},"url":"/comfy/view?type=media&subfolder=studio&filename=synthetic.png","createdAt":"2025-01-01T00:00:00Z","resultSet":{"id":"collection","title":"Collection"},"resultMetadata":{"title":"Base Artwork","notes":"By the creek"},"prompt":"a gum tree","model":"fixture","settings":{"seed":42},"rating":"liked"}'),
		('child','{"id":"child","jobId":"two","ownerId":"owner","parentItemId":"base","type":"image","status":"done","uploaded":true,"url":"/comfy/view?type=media&subfolder=studio&filename=synthetic.png","createdAt":"2025-01-02T00:00:00Z","resultSet":{"id":"collection"},"dream":{"state":"kept"},"model":"fixture"}'),
		('missing','{"id":"missing","ownerId":"owner","type":"image","status":"done","url":"/comfy/view?type=media&subfolder=studio&filename=missing.png"}');
	`); err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(dir, "media", "studio")
	if err := os.MkdirAll(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(filepath.Join(folder, "synthetic.png"))
	if err != nil {
		t.Fatal(err)
	}
	img := image.NewRGBA(image.Rect(0, 0, 8, 8))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	err = png.Encode(f, img)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		t.Fatal(err)
	}
}

func TestLegacySyncServesLiveLegacyData(t *testing.T) {
	ctx := t.Context()
	from := t.TempDir()
	legacyFixture(t, from)
	legacyExec(t, from, `UPDATE studio_gallery SET value=json_remove(value,'$.ownerId')`)
	readOnly(t, from, true)
	bin, gate := t.TempDir(), filepath.Join(t.TempDir(), "open")
	calls := filepath.Join(bin, "calls")
	script := "#!/bin/sh\nwhile [ ! -e \"$STUDIO_TEST_GATE\" ]; do sleep 0.01; done\nfor path do :; done\necho \"$path\" >> " + calls + "\nprintf 'test derivative' > \"$path\"\n"
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("STUDIO_TEST_GATE", gate)
	t.Setenv("STUDIO_TEST_RADIANCE", "fixture")
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	server := loopbackServer(t)
	to := filepath.Join(t.TempDir(), "next")
	configPath := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(configPath, fmt.Appendf(nil, `server: {host: %q, port: %d, public-url: %q}
data-dir: %q
auth: {mode: single-user}
radiance: {url: "http://127.0.0.1:1", api-key-env: STUDIO_TEST_RADIANCE}
legacy: {source: %q, interval: 1h}
`, server.Host, server.Port, server.PublicURL, to, from), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(configPath)
	if err != nil {
		t.Fatal(err)
	}
	runCtx, stop := context.WithCancel(ctx)
	exited := make(chan error, 1)
	go func() { exited <- serve(runCtx, cfg, store.Open) }()
	t.Cleanup(func() {
		stop()
		if err := <-exited; err != nil {
			t.Error(err)
		}
	})
	startup, done := context.WithTimeout(ctx, 5*time.Second)
	err = ready(startup, server.Address())
	done()
	if err != nil {
		t.Fatal(err)
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Jar: jar, Timeout: 5 * time.Second}
	call := func(method, path string, status int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, method, server.PublicURL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != status {
			t.Fatalf("%s %s: %d %s %v", method, path, res.StatusCode, body, err)
		}
		return body
	}
	finished := func(after int64) legacy.SyncResult {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			var status legacy.SyncStatus
			if err := json.Unmarshal(call("GET", "/api/admin/legacy-sync", 200), &status); err != nil {
				t.Fatal(err)
			}
			if !status.Running && status.Last != nil && status.Last.FinishedAt > after {
				if status.Last.Outcome == "failed" {
					t.Fatalf("legacy sync failed: %+v", status.Last)
				}
				return *status.Last
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("legacy sync did not finish")
		return legacy.SyncResult{}
	}
	// Uploads list apart from the gallery, so this reads both.
	gallery := func(filter string) []store.Media {
		t.Helper()
		var items []store.Media
		for _, source := range []string{"", "&origin=upload"} {
			var page struct{ Items []store.Media }
			if err := json.Unmarshal(call("GET", "/api/media?sort=oldest"+filter+source, 200), &page); err != nil {
				t.Fatal(err)
			}
			items = append(items, page.Items...)
		}
		slices.SortFunc(items, func(a, b store.Media) int {
			return cmp.Or(cmp.Compare(a.CreatedAt, b.CreatedAt), cmp.Compare(a.ID, b.ID))
		})
		return slices.CompactFunc(items, func(a, b store.Media) bool { return a.ID == b.ID })
	}
	// Display copies are made in the background, so only thumbnails count.
	ffmpegCalls := func() int {
		data, _ := os.ReadFile(calls)
		return bytes.Count(data, []byte("\n")) - bytes.Count(data, []byte("display.webp\n"))
	}
	call("GET", "/api/me", 200)

	before := tree(t, from)
	first := finished(0)
	items := gallery("")
	if first.Stats.Media != 2 || len(items) != 2 || ffmpegCalls() != 1 {
		t.Fatalf("first sync: %+v %+v, %d thumbnails", first.Stats, items, ffmpegCalls())
	}
	original, err := os.ReadFile(filepath.Join(from, "media", "studio", "synthetic.png"))
	if err != nil {
		t.Fatal(err)
	}
	base := items[0]
	path := fmt.Sprintf("/api/media/%d", base.ID)
	if file := call("GET", path+"/file", 200); !bytes.Equal(file, original) {
		t.Fatal("media was not served from the legacy folder")
	}
	if thumb := call("GET", path+"/thumb", 200); string(thumb) != "test derivative" {
		t.Fatalf("unexpected thumbnail %q", thumb)
	}
	var copies []string
	filepath.WalkDir(filepath.Join(to, "studio"), func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			copies = append(copies, path)
		}
		return err
	})
	if len(copies) != 1 || !strings.HasSuffix(copies[0], filepath.Join("legacy", "studio", "synthetic.png.webp")) {
		t.Fatalf("sync copied legacy media: %v", copies)
	}

	readOnly(t, from, false)
	legacyExec(t, from, `UPDATE studio_gallery SET value=json_set(value,'$.resultMetadata.title','Updated Artwork') WHERE key='base';
		DELETE FROM studio_gallery WHERE key='child';
		INSERT INTO studio_gallery VALUES ('fresh','{"id":"fresh","type":"image","status":"done","url":"/comfy/view?type=media&subfolder=studio&filename=fresh.png","createdAt":"2025-01-03T00:00:00Z"}');`)
	if err := os.WriteFile(filepath.Join(from, "media", "studio", "fresh.png"), original, 0o600); err != nil {
		t.Fatal(err)
	}
	readOnly(t, from, true)
	before = tree(t, from)
	if err := os.Remove(gate); err != nil {
		t.Fatal(err)
	}
	call("POST", "/api/admin/legacy-sync", 202)
	call("POST", "/api/admin/legacy-sync", 409)
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// The removed child takes its Dream history record with it.
	second := finished(first.FinishedAt)
	items = gallery("")
	if len(items) != 2 || items[0].ID != base.ID || items[0].Title != "Updated Artwork" || items[1].Title != "" ||
		second.Stats.Media != 2 || second.Stats.Removed != 2 || ffmpegCalls() != 2 {
		t.Fatalf("second sync: %+v %+v, %d thumbnails", second.Stats, items, ffmpegCalls())
	}

	call("POST", "/api/admin/legacy-sync", 202)
	third := finished(second.FinishedAt)
	if again := gallery(""); len(again) != 2 || again[0].ID != base.ID || again[1].ID != items[1].ID || ffmpegCalls() != 2 || third.Outcome != "unchanged" {
		t.Fatalf("unchanged sync: %+v %+v, %d thumbnails", third.Stats, again, ffmpegCalls())
	}

	// Media trashed or purged in Studio Next stays so while legacy keeps, and changes, its row.
	trashed := fmt.Sprintf("/api/media/%d", items[1].ID)
	call("DELETE", path, 204)
	call("DELETE", path+"/purge", 204)
	call("DELETE", trashed, 204)
	readOnly(t, from, false)
	legacyExec(t, from, `UPDATE studio_gallery SET value=json_set(value,'$.resultMetadata.title','Edited') WHERE key IN ('base','fresh');
		INSERT INTO studio_gallery VALUES
		('one','{"id":"one","type":"image","status":"done","url":"/comfy/view?type=media&subfolder=studio&filename=one.png"}'),
		('two','{"id":"two","type":"image","status":"done","url":"/comfy/view?type=media&subfolder=studio&filename=two.png"}');`)
	for _, name := range []string{"one.png", "two.png"} {
		if err := os.WriteFile(filepath.Join(from, "media", "studio", name), original, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	readOnly(t, from, true)
	call("POST", "/api/admin/legacy-sync", 202)
	fourth := finished(third.FinishedAt)
	live, trash := gallery(""), gallery("&trash=true")
	if len(live) != 2 || len(trash) != 1 || trash[0].ID != items[1].ID || trash[0].Title != "Edited" ||
		fourth.Stats.Info["media deleted in Studio Next"] != 1 || ffmpegCalls() != 4 {
		t.Fatalf("sync after deletes: %+v %+v %+v, %d thumbnails", fourth.Stats, live, trash, ffmpegCalls())
	}
	call("POST", trashed+"/restore", 200)

	// Once legacy drops a row Studio purged, the row may return as new media.
	readOnly(t, from, false)
	legacyExec(t, from, `DELETE FROM studio_gallery WHERE key='base'`)
	readOnly(t, from, true)
	call("POST", "/api/admin/legacy-sync", 202)
	fifth := finished(fourth.FinishedAt)
	readOnly(t, from, false)
	legacyExec(t, from, `INSERT INTO studio_gallery VALUES ('base','{"id":"base","type":"image","status":"done","url":"/comfy/view?type=media&subfolder=studio&filename=synthetic.png"}')`)
	readOnly(t, from, true)
	before = tree(t, from)
	call("POST", "/api/admin/legacy-sync", 202)
	sixth := finished(fifth.FinishedAt)
	if live := gallery(""); len(live) != 4 || sixth.Stats.Media != 4 || ffmpegCalls() != 5 {
		t.Fatalf("sync after legacy delete: %+v %+v, %d thumbnails", sixth.Stats, live, ffmpegCalls())
	}
	if after := tree(t, from); !maps.Equal(before, after) {
		t.Fatalf("sync wrote to the legacy folder: %v %v", before, after)
	}
}

func legacyExec(t *testing.T, dir, query string) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(t.Context(), query); err != nil {
		t.Fatal(err)
	}
}

// readOnly stands in for the read-only legacy mount.
func readOnly(t *testing.T, dir string, on bool) {
	t.Helper()
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		mode := fs.FileMode(0o600)
		if d.IsDir() {
			mode = 0o700
		}
		if on {
			mode &^= 0o200
		}
		return os.Chmod(path, mode)
	})
	if err != nil {
		t.Fatal(err)
	}
	if !on {
		return
	}
	t.Cleanup(func() { readOnly(t, dir, false) })
}

func tree(t *testing.T, dir string) map[string]string {
	t.Helper()
	files := map[string]string{}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		files[path] = fmt.Sprintf("%x", sha256.Sum256(data))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}
