package main

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
	`); err != nil {
		t.Fatal(err)
	}
	source.Close()
	var out, progress bytes.Buffer
	if err := importLegacy(ctx, []string{"--from", from, "--dry-run"}, &out, &progress); err != nil {
		t.Fatal(err)
	}
	want := `Dry run: 2 accounts, 1 groups, 2 media, 2 skipped, 1 verdicts, 1 saved views, 1 lineage links, 3 history records
Gallery rows: 4 (0 unfinished)
Mismatches: 2
- invalid gallery record: 1
- media file missing: 1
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
	t.Setenv("STUDIO_CONFIG", config)
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte("#!/bin/sh\nfor path do :; done\nprintf 'test derivative' > \"$path\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	run := func() {
		t.Helper()
		out.Reset()
		if err := importLegacy(ctx, []string{"--from", from}, &out, &progress); err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(out.String()) != strings.Replace(want, "Dry run", "Import", 1) {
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
	items, err := db.Gallery(ctx, account.ID, store.GalleryFilter{Sort: "oldest"}, nil, 10)
	if err != nil || len(items) != 2 {
		t.Fatalf("imported items: %v %v", items, err)
	}
	base, child := items[0], items[1]
	if child.ParentID == nil || *child.ParentID != base.ID || base.Verdict != "like" || base.Title != "Base Artwork" ||
		base.Notes != "By the creek" || base.Source != "import" || child.Source != "upload" || base.SetID != child.SetID || base.Path != child.Path ||
		!strings.Contains(string(base.Params), `"seed":42`) {
		t.Fatalf("unexpected import metadata: %+v %+v", base, child)
	}
	for _, name := range []string{base.Path, base.Path + ".webp"} {
		if _, err := os.Stat(filepath.Join(to, "studio", name)); err != nil {
			t.Fatal(err)
		}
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
