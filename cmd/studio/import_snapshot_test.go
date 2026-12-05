package main

import (
	"bytes"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLegacySnapshotPreflightReadsWALWithoutWriting(t *testing.T) {
	ctx := t.Context()
	legacy := t.TempDir()
	legacyFixture(t, legacy)
	source, err := sql.Open("sqlite", filepath.Join(legacy, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	source.SetMaxOpenConns(1)
	if _, err := source.ExecContext(ctx, `
		PRAGMA journal_mode=WAL;
		PRAGMA wal_autocheckpoint=0;
		INSERT INTO studio_gallery VALUES
		('pending','{"status":"running","ownerId":"owner"}'),
		('invalid','{'),
		('wal-only','{"id":"wal-only","ownerId":"owner","type":"image","status":"done","parentItemId":"not-imported","url":"/comfy/view?type=media&subfolder=studio&filename=synthetic.png"}');
	`); err != nil {
		t.Fatal(err)
	}

	snapshot := t.TempDir()
	if err := os.MkdirAll(filepath.Join(snapshot, "media", "studio"), 0o700); err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, name := range []string{"studio.sqlite", "studio.sqlite-wal", "media/studio/synthetic.png"} {
		data, err := os.ReadFile(filepath.Join(legacy, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(snapshot, name), data, 0o400); err != nil {
			t.Fatal(err)
		}
		files[name] = data
	}

	t.Setenv("STUDIO_CONFIG", filepath.Join(t.TempDir(), "nonexistent.yaml"))
	scratch := t.TempDir()
	t.Setenv("TMPDIR", scratch)
	var report, progress bytes.Buffer
	err = importLegacy(ctx, []string{"--from", snapshot, "--dry-run", "--fail-on-mismatch"}, &report, &progress)
	if err == nil || !strings.Contains(err.Error(), "found 3 mismatches") {
		t.Fatalf("strict preflight error = %v, report = %s", err, report.String())
	}
	for _, want := range []string{
		"3 media, 3 skipped",
		"Gallery rows: 6 (1 unfinished)",
		"Mismatches: 3",
		"- invalid gallery record: 1",
		"- media file missing: 1",
		"- unresolved media lineage: 1",
	} {
		if !strings.Contains(report.String(), want) {
			t.Errorf("missing %q in report %s", want, report.String())
		}
	}
	entries, err := os.ReadDir(snapshot)
	if err != nil || len(entries) != 3 {
		t.Fatalf("preflight created a file in the snapshot: %v %v", entries, err)
	}
	entries, err = os.ReadDir(scratch)
	if err != nil || len(entries) != 0 {
		t.Fatalf("preflight left recovery files in scratch: %v %v", entries, err)
	}
	for name, before := range files {
		after, err := os.ReadFile(filepath.Join(snapshot, name))
		if err != nil || !bytes.Equal(before, after) {
			t.Fatalf("preflight changed %s", name)
		}
	}
}
