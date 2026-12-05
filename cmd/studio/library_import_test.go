package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestImportLegacyLibrary(t *testing.T) {
	from := t.TempDir()
	legacyFixture(t, from)
	files := map[string]string{
		"workflows/fixture.json":                     `{"studio":{"id":"fixture-profile","name":"Fixture Profile","kind":"image","family":"sdxl","defaults":{"width":384,"height":256,"steps":12}},"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"fixture"}}}}`,
		"guides/prompting.json":                      `{"packs":{"fixture":{"title":"Fixture Guide","text":"Describe the setting."}},"families":{"image":"fixture"}}`,
		"prompt-styles.json":                         `{"styles":[{"id":"natural","kind":"improve","label":"Natural","instruction":"Use natural light."}],"meta":{"version":1}}`,
		"templates.json":                             `{"templates":[{"id":"place","title":"Place","text":"Describe the place."}]}`,
		"presets.json":                               `{"presets":[{"id":"shared","title":"Shared Preset","model":"fixture"}]}`,
		"history/prompt-instructions/compose/1.json": `{"text":"Use concrete details.","version":1}`,
	}
	for relative, value := range files {
		name := filepath.Join(from, relative)
		if err := os.MkdirAll(filepath.Dir(name), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte(value), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", filepath.Join(from, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
		CREATE TABLE studio_user_presets (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,record TEXT NOT NULL);
		INSERT INTO studio_user_presets VALUES ('user-fixture','owner','{"title":"Personal Preset","input":{"profileId":"fixture-profile"}}');
	`); err != nil {
		t.Fatal(err)
	}
	key := fmt.Sprintf("characters:%x", sha256.Sum256([]byte("owner")))
	ref := "gallery:" + base64.RawURLEncoding.EncodeToString([]byte("base"))
	data := fmt.Sprintf(`{"characters":[{"id":"person","name":"Fixture Person","description":"A person by a gum tree","referenceIds":[%q]}]}`, ref)
	if _, err := db.Exec("INSERT INTO studio_documents VALUES (?,?)", key, data); err != nil {
		t.Fatal(err)
	}
	db.Close()

	dest := t.TempDir()
	config := filepath.Join(t.TempDir(), "studio.yaml")
	if err := os.WriteFile(config, []byte(fmt.Sprintf("data-dir: %q\n", dest)), 0o600); err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte("#!/bin/sh\nfor path do :; done\nprintf fixture > \"$path\"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	for _, dry := range []bool{true, false, false} {
		args := []string{"--from", from}
		if dry {
			args = append(args, "--dry-run")
		}
		var out, progress bytes.Buffer
		if err := importLegacy(t.Context(), config, args, &out, &progress); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(out.String(), "Library: 10 records") {
			t.Fatalf("unexpected counts: %s", out.String())
		}
	}
	next, err := sql.Open("sqlite", filepath.Join(dest, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer next.Close()
	var count int
	if err := next.QueryRow("SELECT count(*) FROM library_items WHERE version=1").Scan(&count); err != nil || count != 10 {
		t.Fatalf("Library import duplicated or modified records: %d %v", count, err)
	}
	var reference, preset, family string
	if err := next.QueryRow("SELECT json_extract(data,'$.referenceIds') FROM library_items WHERE kind='people'").Scan(&reference); err != nil ||
		reference == "[]" {
		t.Fatalf("reference wasn't resolved: %q %v", reference, err)
	}
	if err := next.QueryRow("SELECT json_extract(data,'$.model') FROM library_items WHERE kind='presets'").Scan(&preset); err != nil ||
		preset != "fixture" {
		t.Fatalf("preset model wasn't resolved: %q %v", preset, err)
	}
	if err := next.QueryRow("SELECT family FROM model_capabilities WHERE model='fixture'").Scan(&family); err != nil || family != "sdxl" {
		t.Fatalf("the profile's family didn't reach its model: %q %v", family, err)
	}
}
