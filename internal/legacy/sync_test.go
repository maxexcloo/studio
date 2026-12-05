package legacy

import (
	"bytes"
	"database/sql"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store"
)

type harness struct {
	t               *testing.T
	from, to, calls string
	db              *store.Store
	syncer          *Syncer
}

// newHarness makes a legacy data folder with an administrator, a user in a group, toggles,
// a saved view, a prompt style and gallery rows r0 to r7 sharing one original. Its ffmpeg
// fails, and logs, for any original that reads "broken".
func newHarness(t *testing.T) *harness {
	h := &harness{t: t, from: t.TempDir(), to: t.TempDir()}
	bin := t.TempDir()
	h.calls = filepath.Join(bin, "calls")
	script := "#!/bin/sh\nfor a do [ \"$previous\" = -i ] && in=$a; previous=$a; done\n" +
		"if grep -q broken \"$in\"; then echo broken >> " + h.calls + "; exit 1; fi\nprintf thumb > \"$a\"\n"
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	h.legacy(`CREATE TABLE studio_documents (name TEXT PRIMARY KEY,value TEXT NOT NULL);
		CREATE TABLE studio_gallery (key TEXT PRIMARY KEY,value TEXT NOT NULL);
		INSERT INTO studio_documents VALUES
		('accounts','{"accounts":[{"id":"owner","username":"Owner","role":"administrator","oidc":{"issuer":"https://id.example","subject":"owner"}},
			{"id":"member","username":"Member","role":"user","accessProfileId":"user","oidc":{"issuer":"https://id.example","subject":"member"}}],
			"profiles":{"user":{"name":"Legacy Users","allModels":true}}}'),
		('preferences:owner','{"loras":false,"galleryViews":[{"id":"river","name":"River","filters":{}}]}');`)
	for n := range 8 {
		h.row(fmt.Sprintf("r%d", n), "a.png", "")
	}
	h.file("media/a.png", "original")
	h.file("prompt-styles.json", `{"styles":[{"id":"natural","label":"Natural"}]}`)
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(h.to, database))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, err := media.New(filepath.Join(h.to, "studio"), db, events.New())
	if err != nil {
		t.Fatal(err)
	}
	if err := files.UseLegacy(filepath.Join(h.from, "media")); err != nil {
		t.Fatal(err)
	}
	h.db, h.syncer = db, NewSyncer(h.from, h.to, time.Hour, db, files, events.New())
	return h
}

func (h *harness) legacy(query string) {
	h.t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(h.from, database))
	if err != nil {
		h.t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.ExecContext(h.t.Context(), query); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) row(key, file, title string) {
	h.legacy(fmt.Sprintf(`INSERT OR REPLACE INTO studio_gallery VALUES ('%s','{"id":"%[1]s","ownerId":"owner","type":"image","status":"done","title":"%s","url":"/comfy/view?type=media&filename=%s"}')`,
		key, title, file))
}

func (h *harness) file(name, content string) {
	h.t.Helper()
	path := filepath.Join(h.from, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) sync() SyncResult {
	h.t.Helper()
	if !h.syncer.begin() {
		h.t.Fatal("a sync is already running")
	}
	h.syncer.run(h.t.Context())
	result := *h.syncer.Status().Last
	if result.Outcome == "failed" {
		h.t.Fatalf("sync failed: %s", result.Error)
	}
	return result
}

// next reads one value from Studio.
func (h *harness) next(query string) string {
	h.t.Helper()
	var value string
	if err := h.db.Read(h.t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(h.t.Context(), query).Scan(&value)
	}); err != nil {
		h.t.Fatalf("%s: %v", query, err)
	}
	return value
}

func (h *harness) edit(query string) {
	h.t.Helper()
	if err := h.db.Write(h.t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(h.t.Context(), query)
		return err
	}); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) thumbnailRuns(name string) int {
	data, _ := os.ReadFile(h.calls)
	return bytes.Count(data, []byte(name))
}

func TestSyncKeepsStudioEditsUntilLegacyChanges(t *testing.T) {
	h := newHarness(t)
	h.sync()
	editable := `SELECT g.name||' '||a.role||' '||a.disabled||' '||a.feature_off||' '||v.name||' '||l.name||' '||l.version
		FROM accounts a, account_groups g, gallery_views v, library_items l, accounts o
		WHERE a.legacy_id='member' AND g.id='user' AND o.legacy_id='owner' AND v.account_id=o.id AND l.id='legacy:natural'`
	if got := h.next(editable); got != `Legacy Users user 0 {} River Natural 1` {
		t.Fatalf("first sync: %s", got)
	}
	if got := h.next(`SELECT feature_off FROM accounts WHERE legacy_id='owner'`); got != `{"loras":true}` {
		t.Fatalf("legacy toggles: %s", got)
	}

	h.edit(`UPDATE account_groups SET name='Next Users' WHERE id='user';
		UPDATE accounts SET role='administrator',disabled=1,feature_off='{"dream":true}' WHERE legacy_id='member';
		UPDATE accounts SET feature_off='{"loras":false,"dream":true}' WHERE legacy_id='owner';
		UPDATE gallery_views SET name='Next View';
		UPDATE library_items SET name='Next Style',version=2 WHERE id='legacy:natural';`)
	h.row("fresh", "a.png", "")
	h.sync()
	want := `Next Users administrator 1 {"dream":true} Next View Next Style 2`
	if got := h.next(editable); got != want {
		t.Fatalf("unchanged legacy overwrote Studio's edits: %s", got)
	}

	h.legacy(`UPDATE studio_documents SET value=replace(value,'Legacy Users','Renamed Users') WHERE name='accounts';
		UPDATE studio_documents SET value=replace(replace(value,'River','Creek'),'"loras":false','"loras":true') WHERE name='preferences:owner';`)
	h.file("prompt-styles.json", `{"styles":[{"id":"natural","label":"Daylight"}]}`)
	h.sync()
	if got := h.next(editable); got != `Renamed Users administrator 1 {"dream":true} Creek Daylight 3` {
		t.Fatalf("changed legacy rows: %s", got)
	}
	if got := h.next(`SELECT feature_off FROM accounts WHERE legacy_id='owner'`); got != `{"loras":false,"dream":true}` {
		t.Fatalf("toggles were not merged: %s", got)
	}
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.accounts[1].username','Member Two') WHERE name='accounts'`)
	h.sync()
	if got := h.next(editable); !strings.HasPrefix(got, "Renamed Users user 0 ") {
		t.Fatalf("changed legacy account: %s", got)
	}
}

func TestSyncSafeguards(t *testing.T) {
	h := newHarness(t)
	h.row("broken", "broken.png", "")
	h.file("media/broken.png", "broken")
	// A cutover copied r0 before the sync began; one from before legacy rows were hashed has no hash.
	stats, err := Run(t.Context(), h.from, h.to, false, io.Discard)
	if err != nil || !slices.Equal(stats.ThumbnailFailures, []string{"broken"}) || stats.Media != 8 {
		t.Fatalf("cutover with a failing thumbnail: %+v %v", stats, err)
	}
	if entries, err := os.ReadDir(filepath.Join(h.to, snapshots)); err != nil || len(entries) != 0 {
		t.Fatalf("cutover snapshots: %v %v", entries, err)
	}
	h.edit(`DELETE FROM media WHERE legacy_key<>'r0'; UPDATE media SET legacy_hash=NULL`)
	copied := h.next(`SELECT path FROM media WHERE legacy_key='r0'`)
	runs := h.thumbnailRuns("broken")

	first := h.sync()
	if first.Stats.Media != 8 || !slices.Equal(first.Stats.ThumbnailFailures, []string{"broken"}) || h.thumbnailRuns("broken") != runs+1 {
		t.Fatalf("first sync: %+v, %d broken thumbnails", first.Stats, h.thumbnailRuns("broken"))
	}
	if h.next(`SELECT path FROM media WHERE legacy_key='r0'`) != copied {
		t.Fatal("sync repointed a copied original at legacy")
	}
	if again := h.sync(); again.Outcome != "unchanged" {
		t.Fatalf("unchanged legacy ran a pass: %+v", again)
	}
	h.file("prompt-styles.json", `{"styles":[{"id":"natural","label":"Daylight"}]}`)
	if touched := h.sync(); touched.Outcome == "unchanged" {
		t.Fatal("a Library file change waited for the legacy database")
	}

	// Unchanged, the broken row is skipped without ffmpeg; changed, it is tried again.
	h.row("fresh", "a.png", "")
	if second := h.sync(); !slices.Equal(second.Stats.ThumbnailFailures, []string{"broken"}) || h.thumbnailRuns("broken") != runs+1 {
		t.Fatalf("unchanged broken row: %+v, %d broken thumbnails", second.Stats, h.thumbnailRuns("broken"))
	}
	h.row("broken", "broken.png", "Retitled")
	h.sync()
	if h.thumbnailRuns("broken") != runs+2 {
		t.Fatalf("changed broken row was not retried: %d", h.thumbnailRuns("broken"))
	}

	// Six of the eight rows referencing legacy going looks like a lost source; the copy never goes.
	h.legacy(`DELETE FROM studio_gallery WHERE key IN ('r0','r1','r2','r3','r4','r5','r6')`)
	if err := os.Remove(filepath.Join(h.from, "prompt-styles.json")); err != nil {
		t.Fatal(err)
	}
	refused := h.sync()
	if refused.Stats.Mismatches["removals withheld: media"] != 1 || refused.Stats.Removed != 0 || h.next(`SELECT count(*) FROM media`) != "9" ||
		h.next(`SELECT count(*) FROM library_items WHERE id='legacy:natural'`) != "1" {
		t.Fatalf("large removal: %+v", refused.Stats)
	}
	h.row("r1", "a.png", "")
	h.row("r2", "a.png", "")
	pruned := h.sync()
	if pruned.Stats.Removed != 4 || h.next(`SELECT count(*) FROM media`) != "5" || h.next(`SELECT count(*) FROM media WHERE legacy_key='r0'`) != "1" {
		t.Fatalf("small removal: %+v", pruned.Stats)
	}

	h.legacy(`DELETE FROM studio_gallery`)
	empty := h.sync()
	if empty.Stats.Mismatches["removals withheld: legacy gallery is empty"] != 1 || h.next(`SELECT count(*) FROM media`) != "5" {
		t.Fatalf("empty gallery: %+v", empty.Stats)
	}
}

func TestSyncRestrictsModelsOfUncensoredProfiles(t *testing.T) {
	h := newHarness(t)
	h.file("workflows/a-plain.json", `{"studio":{"id":"a-plain","kind":"image"},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"shared-model"}}}}`)
	h.file("workflows/b-spicy.json", `{"studio":{"id":"b-spicy","kind":"image","uncensored":true},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"shared-model"}}}}`)
	h.file("workflows/combined.json", `{"studio":{"id":"combined","kind":"video","uncensored":true,"backend":"radiance","backends":{
		"comfyui":{"graph":{"1":{"class_type":"UNETLoader","inputs":{"model":"comfy-file"}}}},
		"radiance":{"defaults":{"steps":8},"graph":{"1":{"class_type":"RadianceVideoGenerate","inputs":{"model":"combined-model"}}}}}}}`)
	h.file("workflows/flat.json", `{"studio":{"id":"flat","kind":"image"},
		"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"flat-model"}}}`)
	h.sync()
	models := `SELECT group_concat(id||' '||(data->>'kind')||' '||uncensored||' '||
		EXISTS(SELECT 1 FROM restricted_models WHERE model=id),', ') FROM (SELECT * FROM library_items WHERE kind='models' ORDER BY id)`
	if got := h.next(models); got != "combined-model video 1 1, flat-model image 0 0, shared-model image 1 1" {
		t.Fatalf("legacy profile models: %s", got)
	}
	if got := h.next(`SELECT data->>'$.defaults.num_inference_steps' FROM library_items WHERE id='combined-model'`); got != "8" {
		t.Fatalf("combined profile defaults: %s", got)
	}
}
