package legacy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"testing/fstest"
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
	files.UseLegacy(h.from)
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

func TestSyncAccountPreferences(t *testing.T) {
	h := newHarness(t)
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.tileCaptions',json('true'),'$.galleryWork','running') WHERE name='preferences:owner'`)
	h.sync()
	prefs := `SELECT p.value FROM account_preferences p JOIN accounts a ON a.id=p.account_id WHERE a.legacy_id='owner'`
	if got := h.next(prefs); got != `{"galleryWork":"running","tileCaptions":true}` {
		t.Fatalf("first sync: %s", got)
	}
	h.edit(`UPDATE account_preferences SET value='{"galleryWork":"none","promptHistory":false}'`)
	h.sync()
	if got := h.next(prefs); got != `{"galleryWork":"none","promptHistory":false}` {
		t.Fatalf("unchanged legacy overwrote Studio's edits: %s", got)
	}
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.galleryWork','everything') WHERE name='preferences:owner'`)
	if result := h.sync(); result.Stats.Mismatches["invalid gallery work preference"] != 1 {
		t.Fatalf("invalid gallery work: %+v", result.Stats)
	}
	if got := h.next(prefs); got != `{"galleryWork":"none","promptHistory":false,"tileCaptions":true}` {
		t.Fatalf("changed legacy preferences: %s", got)
	}
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.appearance',json('{"background":"warm","colour":"teal","colourScheme":"dark","layout":"fixed","motion":"fast","rounding":"round"}')) WHERE name='preferences:owner'`)
	h.sync()
	if got := h.next(prefs); got != `{"galleryWork":"none","promptHistory":false,"tileCaptions":true,"appearance":{"accent":"teal","colourScheme":"dark","corners":"round","layout":"fixed","motion":"fast","theme":"warm"}}` {
		t.Fatalf("legacy appearance: %s", got)
	}
	h.edit(`UPDATE account_preferences SET value=json_set(value,'$.appearance.accent','red','$.appearance.density','compact','$.tileCaptions',json('false'))`)
	h.sync()
	if got := h.next(prefs); got != `{"galleryWork":"none","promptHistory":false,"tileCaptions":false,"appearance":{"accent":"red","colourScheme":"dark","corners":"round","layout":"fixed","motion":"fast","theme":"warm","density":"compact"}}` {
		t.Fatalf("unchanged legacy appearance overwrote Studio's edits: %s", got)
	}
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.appearance.motion','off') WHERE name='preferences:owner'`)
	h.sync()
	if got := h.next(prefs); got != `{"galleryWork":"none","promptHistory":false,"tileCaptions":false,"appearance":{"accent":"teal","colourScheme":"dark","corners":"round","layout":"fixed","motion":"off","theme":"warm","density":"compact"}}` {
		t.Fatalf("changed legacy appearance: %s", got)
	}
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.appearance.colour','mauve') WHERE name='preferences:owner'`)
	if result := h.sync(); result.Stats.Mismatches["invalid appearance preference"] != 1 {
		t.Fatalf("invalid appearance: %+v", result.Stats)
	}
}

func TestSyncImportsRedlibFeeds(t *testing.T) {
	h := newHarness(t)
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.redlibFeeds',json('[
		{"id":"a1","name":"Birds","path":"/r/Parrots+corvids"},{"id":"a2","name":"u/Spez","path":"/user/Spez/submitted"},
		{"id":"a3","name":"Broken","path":"/r/a"}]')) WHERE name='preferences:owner'`)
	feeds := `SELECT group_concat(id||' '||name||' '||subreddits||' '||user,' | ') FROM (SELECT * FROM reddit_feeds ORDER BY id)`
	for range 2 {
		if stats := h.sync().Stats; !reflect.DeepEqual(stats.MismatchKeys["invalid Redlib feed"], []string{"preferences:owner: a3"}) {
			t.Fatalf("invalid feed: %+v", stats)
		}
		if got := h.next(feeds); got != `a1 Birds ["corvids","parrots"]  | a2 u/Spez [] Spez` {
			t.Fatalf("feeds: %s", got)
		}
	}
	h.edit(`UPDATE reddit_feeds SET name='Corvids' WHERE id='a1'`)
	h.sync()
	if got := h.next(`SELECT name FROM reddit_feeds WHERE id='a1'`); got != "Corvids" {
		t.Fatalf("unchanged legacy overwrote Studio's edit: %s", got)
	}
}

func TestSyncSafeguards(t *testing.T) {
	h := newHarness(t)
	h.row("broken", "broken.png", "")
	h.file("media/broken.png", "broken")
	// A cutover copied r0 before the sync began; one from before legacy rows were hashed has no hash.
	stats, err := Run(t.Context(), h.from, h.to, false, io.Discard)
	if err != nil || stats.Info["media recorded without a thumbnail"] != 1 || stats.Media != 9 || stats.Copied != 2 {
		t.Fatalf("cutover with a failing thumbnail: %+v %v", stats, err)
	}
	if entries, err := os.ReadDir(filepath.Join(h.to, snapshots)); err != nil || len(entries) != 0 {
		t.Fatalf("cutover snapshots: %v %v", entries, err)
	}
	h.edit(`DELETE FROM media WHERE legacy_key<>'r0'; UPDATE media SET legacy_hash=NULL`)
	copied := h.next(`SELECT path FROM media WHERE legacy_key='r0'`)
	runs := h.thumbnailRuns("broken")

	// The sync still records a row it can't thumbnail, so Studio can show and delete it.
	first := h.sync()
	if first.Stats.Media != 9 || first.Stats.MismatchCount() != 0 || first.Stats.Info["media recorded without a thumbnail"] != 1 || h.thumbnailRuns("broken") != runs+1 {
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

	// Unchanged, the broken row stays as recorded without ffmpeg; changed, it is tried again.
	h.row("fresh", "a.png", "")
	if second := h.sync(); second.Stats.MismatchCount() != 0 || h.thumbnailRuns("broken") != runs+1 {
		t.Fatalf("unchanged broken row: %+v, %d broken thumbnails", second.Stats, h.thumbnailRuns("broken"))
	}
	h.row("broken", "broken.png", "Retitled")
	h.sync()
	if h.thumbnailRuns("broken") != runs+2 {
		t.Fatalf("changed broken row was not retried: %d", h.thumbnailRuns("broken"))
	}
	// Moved to Trash in Studio, it stays there however legacy changes it.
	h.edit(`UPDATE media SET deleted_at=1 WHERE legacy_key='broken'`)
	h.row("broken", "broken.png", "Retitled again")
	if trashed := h.sync(); trashed.Stats.MismatchCount() != 0 ||
		h.next(`SELECT count(*)||' '||max(deleted_at) FROM media WHERE legacy_key='broken'`) != "1 1" {
		t.Fatalf("trashed broken row: %+v", trashed.Stats)
	}

	// Six of the eight rows referencing legacy going looks like a lost source; the copy never goes.
	h.legacy(`DELETE FROM studio_gallery WHERE key IN ('r0','r1','r2','r3','r4','r5','r6')`)
	if err := os.Remove(filepath.Join(h.from, "prompt-styles.json")); err != nil {
		t.Fatal(err)
	}
	refused := h.sync()
	if refused.Stats.Mismatches["removals withheld: media"] != 1 || refused.Stats.Removed != 0 || h.next(`SELECT count(*) FROM media`) != "10" ||
		h.next(`SELECT count(*) FROM library_items WHERE id='legacy:natural'`) != "1" {
		t.Fatalf("large removal: %+v", refused.Stats)
	}
	h.row("r1", "a.png", "")
	h.row("r2", "a.png", "")
	pruned := h.sync()
	if pruned.Stats.Removed != 4 || h.next(`SELECT count(*) FROM media`) != "6" || h.next(`SELECT count(*) FROM media WHERE legacy_key='r0'`) != "1" {
		t.Fatalf("small removal: %+v", pruned.Stats)
	}

	h.legacy(`DELETE FROM studio_gallery`)
	empty := h.sync()
	if empty.Stats.Mismatches["removals withheld: legacy gallery is empty"] != 1 || h.next(`SELECT count(*) FROM media`) != "6" {
		t.Fatalf("empty gallery: %+v", empty.Stats)
	}
}

// A shutdown part-way through a first pass keeps the batches it recorded; the next pass
// resumes after them and prunes only once it has read all of legacy.
func TestSyncResumesAfterShutdown(t *testing.T) {
	h := newHarness(t)
	h.row("gone", "a.png", "")
	h.sync()
	synced := h.syncer.fingerprint
	h.legacy(`DELETE FROM studio_gallery WHERE key='gone'`)

	// This ffmpeg logs each original and, while the stop pipe exists, signals it and hangs on one.
	bin := t.TempDir()
	calls, stop := filepath.Join(bin, "calls"), filepath.Join(bin, "stop")
	script := "#!/bin/sh\nfor a do [ \"$previous\" = -i ] && in=$a; previous=$a; done\necho \"$in\" >> " + calls + "\n" +
		"if [ -p " + stop + " ] && grep -q stop \"$in\"; then echo > " + stop + "; exec sleep 60; fi\nprintf thumb > \"$a\"\n"
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	// b064 opens the second batch of thumbnails.
	for n := range 150 {
		key := fmt.Sprintf("b%03d", n)
		h.row(key, key+".png", "")
		h.file("media/"+key+".png", key)
	}
	h.file("media/b064.png", "stop")
	if err := syscall.Mkfifo(stop, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	go func() {
		if f, err := os.Open(stop); err == nil {
			_, _ = io.ReadAll(f)
			f.Close()
		}
		cancel()
	}()
	if !h.syncer.begin() {
		t.Fatal("a sync is already running")
	}
	h.syncer.run(ctx)
	if result := h.syncer.Status().Last; result.Outcome != "failed" || !strings.Contains(result.Error, "context canceled") {
		t.Fatalf("interrupted sync: %+v", result)
	}
	if got := h.next(`SELECT count(*) FROM media WHERE legacy_key LIKE 'b%'`) + " " + h.next(`SELECT count(*) FROM media WHERE legacy_key='gone'`); got != "64 1" {
		t.Fatalf("interrupted sync kept the wrong rows or pruned: %s", got)
	}
	if h.syncer.fingerprint != synced {
		t.Fatal("interrupted sync recorded its fingerprint")
	}
	if entries, err := os.ReadDir(filepath.Join(h.to, snapshots)); err != nil || len(entries) != 0 {
		t.Fatalf("interrupted sync left snapshots: %v %v", entries, err)
	}

	if err := os.Remove(stop); err != nil {
		t.Fatal(err)
	}
	before, _ := os.ReadFile(calls)
	resumed := h.sync()
	after, _ := os.ReadFile(calls)
	for n := range 64 {
		if bytes.Contains(after[len(before):], fmt.Appendf(nil, "b%03d.png", n)) {
			t.Fatalf("resumed sync remade the thumbnail of recorded row b%03d", n)
		}
	}
	if resumed.Stats.Media != 158 || resumed.Stats.Removed != 1 || resumed.Stats.Mismatches["media thumbnail failed"] != 0 || h.syncer.fingerprint == synced {
		t.Fatalf("resumed sync: %+v", resumed.Stats)
	}
	if got := h.next(`SELECT count(*)||' '||count(DISTINCT legacy_key) FROM media WHERE legacy_key LIKE 'b%'`) + " " + h.next(`SELECT count(*) FROM media WHERE legacy_key='gone'`); got != "150 150 0" {
		t.Fatalf("resumed sync rows: %s", got)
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

// item adds a legacy gallery row on a.png with extra JSON fields.
func (h *harness) item(key, extra string) {
	h.legacy(fmt.Sprintf(`INSERT OR REPLACE INTO studio_gallery VALUES ('%s','{"id":"%[1]s","ownerId":"owner","type":"image","status":"done",
		"url":"/comfy/view?type=media&filename=a.png",%s}')`, key, extra))
}

func TestSyncMapsOriginsCaptionsAndViews(t *testing.T) {
	h := newHarness(t)
	h.item("dream", `"dream":{"cardId":"c"}`)
	h.item("dream-set", `"dream":null,"resultSet":{"id":"s","source":"dream"}`)
	h.item("chat", `"chat":{"conversationId":"c1"}`)
	h.item("captioned", `"caption":{"text":" A fox in snow. ","tags":["fox","snow","fox",3],"version":"old"}`)
	h.item("tags-only", `"caption":{"tags":["fox"]}`)
	h.legacy(`UPDATE studio_documents SET value='{"galleryViews":[{"id":"found","name":"Found","search":"fox","sort":"liked",
		"filters":{"model":["m"],"lora":["l"],"tag":["fox"],"size":["over-2k"],"aspect":["square"],"origin":["dream","other"],
		"comparison":"compared","viewed":"unviewed","rating":"unrated","date":"week","uploads":true}}]}' WHERE name='preferences:owner'`)
	h.sync()

	origins := h.next(`SELECT group_concat(legacy_key||'='||origin, ' ') FROM (SELECT * FROM media WHERE legacy_key IN ('dream','dream-set','chat','r0') ORDER BY legacy_key)`)
	if origins != "chat=mcp dream=dream dream-set=dream r0=composer" {
		t.Fatalf("origins: %s", origins)
	}
	if got := h.next(`SELECT caption||'|'||tags||'|'||described FROM media WHERE legacy_key='captioned'`); got != `A fox in snow.|["fox","snow"]|legacy` {
		t.Fatalf("caption: %s", got)
	}
	if got := h.next(`SELECT caption||'|'||tags||'|'||described FROM media WHERE legacy_key='tags-only'`); got != `|[]|` {
		t.Fatalf("tags without a caption: %s", got)
	}
	owner, _ := strconv.ParseInt(h.next(`SELECT id FROM accounts WHERE legacy_id='owner'`), 10, 64)
	if n, err := h.db.CountGallery(t.Context(), owner, store.GalleryFilter{Tags: []string{"fox"}}); err != nil || n != 1 {
		t.Fatalf("tag filter: %d %v", n, err)
	}
	h.edit(`UPDATE media SET described='current' WHERE legacy_key<>'captioned'`)
	if item, err := h.db.Undescribed(t.Context()); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("an imported caption waits for describing again: %+v %v", item, err)
	}

	var view store.GalleryFilter
	if err := json.Unmarshal([]byte(h.next(`SELECT filters FROM gallery_views WHERE id='legacy:found'`)), &view); err != nil {
		t.Fatal(err)
	}
	unviewed := false
	want := store.GalleryFilter{Search: "fox", Sort: "liked", Models: []string{"m"}, LoRAs: []string{"l"}, Tags: []string{"fox"},
		Sizes: []string{"over-2k"}, Aspects: []string{"square"}, Origins: []string{"dream", "composer"}, Comparison: "compared",
		Viewed: &unviewed, Verdict: "neutral", ExcludeDisliked: true}
	if !reflect.DeepEqual(view, want) {
		t.Fatalf("view filters: %+v", view)
	}
}

func TestSyncHidesDislikedInViews(t *testing.T) {
	h := newHarness(t)
	h.legacy(`UPDATE studio_documents SET value='{"galleryViews":[{"id":"all","name":"All","filters":{}},
		{"id":"bad","name":"Bad","filters":{"rating":"disliked"}}]}' WHERE name='preferences:owner'`)
	h.sync()
	excluded := `SELECT group_concat(id||'='||coalesce(filters->>'excludeDisliked',0)) FROM (SELECT * FROM gallery_views ORDER BY id)`
	if got := h.next(excluded); got != "legacy:all=1,legacy:bad=0" {
		t.Fatalf("views hiding disliked: %s", got)
	}

	// As a sync before the flag left it, with the views renamed in Studio since.
	h.edit(`DELETE FROM legacy_hashes WHERE kind='view-disliked';
		UPDATE gallery_views SET name='Next View', filters=json_remove(filters,'$.excludeDisliked')`)
	h.syncer.fingerprint = ""
	h.sync()
	if got := h.next(excluded) + " " + h.next(`SELECT group_concat(DISTINCT name) FROM gallery_views`); got != "legacy:all=1,legacy:bad=0 Next View" {
		t.Fatalf("sync replaced Studio's edits: %s", got)
	}
}

func TestSyncTitlesSets(t *testing.T) {
	h := newHarness(t)
	h.item("a", `"resultSet":{"id":"s","title":"Harbour Study"}`)
	h.item("b", `"resultSet":{"id":"s","title":"Harbour Study"}`)
	h.sync()
	title := `SELECT group_concat(title) FROM set_titles WHERE set_id='legacy:set:s'`
	if got := h.next(title); got != "Harbour Study" {
		t.Fatalf("set title: %q", got)
	}
	h.edit(`UPDATE set_titles SET title='Next Set'`)
	h.syncer.fingerprint = ""
	h.sync()
	if got := h.next(title); got != "Next Set" {
		t.Fatalf("sync replaced Studio's title: %q", got)
	}

	h.item("a", `"resultSet":{"id":"s","title":"Harbour at Night"}`)
	h.sync()
	if got := h.next(title); got != "Harbour at Night" {
		t.Fatalf("legacy rename: %q", got)
	}
	h.legacy(`DELETE FROM studio_gallery WHERE key IN ('a','b')`)
	h.sync()
	if got := h.next(`SELECT count(*) FROM set_titles`); got != "0" {
		t.Fatalf("set title outlived its set: %s", got)
	}
}

func TestSyncRemapKeepsStudioEdits(t *testing.T) {
	h := newHarness(t)
	h.item("fresh", `"caption":{"text":"A fox.","tags":["fox"]},"dream":{"cardId":"c"}`)
	h.item("redescribed", `"caption":{"text":"A hare.","tags":["hare"]}`)
	h.sync()
	// As an older mapping left them: legacy unchanged, without the fields it lacked, and edited in Studio since.
	h.edit(`UPDATE media SET legacy_hash='v1:'||substr(legacy_hash,4),origin='composer',caption='',tags='[]',described='';
		UPDATE legacy_hashes SET hash='v1:'||substr(hash,4);
		UPDATE media SET title='Next Title' WHERE legacy_key='fresh';
		UPDATE media SET caption='A rabbit.',tags='["rabbit"]',described='current' WHERE legacy_key='redescribed';
		UPDATE account_groups SET name='Next Users' WHERE id='user';
		UPDATE gallery_views SET name='Next View';`)
	h.syncer.fingerprint = ""
	h.sync()

	if got := h.next(`SELECT title||'|'||origin||'|'||caption||'|'||tags||'|'||described FROM media WHERE legacy_key='fresh'`); got != `Next Title|dream|A fox.|["fox"]|legacy` {
		t.Fatalf("remapped row: %s", got)
	}
	if got := h.next(`SELECT caption||'|'||tags||'|'||described FROM media WHERE legacy_key='redescribed'`); got != `A rabbit.|["rabbit"]|current` {
		t.Fatalf("remap replaced Studio's caption: %s", got)
	}
	if got := h.next(`SELECT g.name||' '||v.name FROM account_groups g, gallery_views v WHERE g.id='user'`); got != "Next Users Next View" {
		t.Fatalf("remap replaced Studio's edits: %s", got)
	}
	if got := h.next(`SELECT count(*) FROM media WHERE legacy_hash NOT LIKE '`+mapping+`%'`) + h.next(`SELECT count(*) FROM legacy_hashes WHERE hash NOT LIKE '`+mapping+`%'`); got != "00" {
		t.Fatalf("hashes left on the older mapping: %s", got)
	}

	h.item("redescribed", `"caption":{"text":"A grey hare.","tags":["hare"]}`)
	h.sync()
	if got := h.next(`SELECT caption||'|'||described FROM media WHERE legacy_key='redescribed'`); got != `A grey hare.|legacy` {
		t.Fatalf("changed legacy caption: %s", got)
	}
}

func TestSyncNamesModelsAndKeepsRunDetails(t *testing.T) {
	h := newHarness(t)
	h.file("workflows/image-moss-fast.json", `{"studio":{"id":"image-moss-fast","name":"Moss · 8 Steps","kind":"image"},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"moss"}}}}`)
	h.item("run", `"model":"custom:image-moss-fast","createdAt":"2026-11-29T08:15:00Z",
		"settings":{"steps":8,"cfg":1.5,"width":1024,"height":1024,"seed":5},"timing":{"runMs":4000,"queueMs":1000}`)
	h.legacy(`UPDATE studio_documents SET value='{"galleryViews":[{"id":"moss","name":"Moss","filters":{"model":["custom:image-moss-fast","custom:gone"]}}]}'
		WHERE name='preferences:owner'`)
	h.sync()
	if got := h.next(`SELECT filters->>'models' FROM gallery_views WHERE id='legacy:moss'`); got != `["moss","custom:gone"]` {
		t.Fatalf("view models: %s", got)
	}
	run := `SELECT model||' '||(params->>'num_inference_steps')||' '||(params->>'guidance_scale')||' '||(params->>'size')||' '||(params->>'fileName')||' '||title FROM media WHERE legacy_key='run'`
	if got := h.next(run); got != "moss 8 1.5 1024x1024 a.png " {
		t.Fatalf("first sync: %s", got)
	}
	// As the previous mapping left it, retitled in Studio since.
	h.edit(`UPDATE media SET legacy_hash='v2:'||substr(legacy_hash,4),model='custom:image-moss-fast',params='{}',title='Next Title';
		UPDATE legacy_hashes SET hash='v2:'||substr(hash,4)`)
	h.syncer.fingerprint = ""
	h.sync()
	if got := h.next(run); got != "moss 8 1.5 1024x1024 a.png Next Title" {
		t.Fatalf("remapped row: %s", got)
	}
	owner, _ := strconv.ParseInt(h.next(`SELECT id FROM accounts WHERE legacy_id='owner'`), 10, 64)
	id, _ := strconv.ParseInt(h.next(`SELECT id FROM media WHERE legacy_key='run'`), 10, 64)
	timing, err := h.db.MediaTiming(t.Context(), owner, id)
	if err != nil || timing == nil || timing.StartedAt == nil || *timing.StartedAt-timing.QueuedAt != 1000 || timing.FinishedAt-*timing.StartedAt != 4000 {
		t.Fatalf("timing: %+v %v", timing, err)
	}
}

func TestSyncNamesEveryModelItsRowsRan(t *testing.T) {
	h := newHarness(t)
	radiance := func(id, name, model string) string {
		return fmt.Sprintf(`{"studio":{"id":%q,"name":%q,"kind":"image"},"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":%q}}}}`, id, name, model)
	}
	h.file("workflows/moss.json", radiance("moss", "Moss", "moss"))
	h.file("workflows/draft.json", strings.Replace(radiance("draft", "Draft", "draft-model"), `"kind"`, `"uncensored":true,"kind"`, 1))
	h.file("workflows/.studio-meta.json", `{"draft":{"aiDrafted":true}}`)
	h.file("workflows/comfy.json", `{"studio":{"id":"comfy","name":"Comfy SDXL","kind":"image"},"graph":{"1":{"class_type":"UNETLoader","inputs":{}}}}`)
	for _, gone := range []struct{ id, name, model string }{{"gone", "Gone · 4 Steps", "gone-model"}, {"mine", "Theirs", "studio-model"}} {
		text, _ := json.Marshal(radiance(gone.id, gone.name, gone.model))
		h.file("history/profiles/"+gone.id+"/1.json", fmt.Sprintf(`{"id":%q,"version":1,"at":"2026-01-01T00:00:00.000Z","text":%s}`, gone.id, text))
	}
	for key, model := range map[string]string{"draft": "custom:draft", "gone": "custom:gone", "comfy": "custom:comfy", "lost": "custom:lost", "moss": "custom:moss"} {
		h.item(key, `"model":"`+model+`"`)
	}
	h.item("grok", `"model":"grok-imagine-video","settings":{"profileName":"Grok Imagine"}`)
	h.sync()
	h.edit(`INSERT INTO library_items VALUES (0,'models','studio-model','Mine','','{"kind":"image"}',0,1)`)
	h.item("mine", `"model":"custom:mine"`)
	h.syncer.fingerprint = ""
	h.sync()
	if got := h.next(`SELECT group_concat(legacy_key||'='||model,' ') FROM (SELECT * FROM media WHERE legacy_key NOT LIKE 'r%' ORDER BY legacy_key)`); got !=
		"comfy=custom:comfy draft=draft-model gone=gone-model grok=grok-imagine-video lost=custom:lost mine=studio-model moss=moss" {
		t.Fatalf("models: %s", got)
	}
	if got := h.next(`SELECT group_concat(id||'='||name||' '||(data->>'kind'),', ') FROM (SELECT * FROM library_items WHERE kind='models' ORDER BY id)`); got !=
		"custom:comfy=Comfy SDXL image, draft-model=Draft image, gone-model=Gone · 4 Steps image, grok-imagine-video=Grok Imagine image, moss=Moss image, studio-model=Mine image" {
		t.Fatalf("model names: %s", got)
	}
	// Name records only name: an uncensored drafted profile restricts nothing through them.
	if got := h.next(`SELECT uncensored FROM library_items WHERE kind='models' AND id='draft-model'`); got != "0" {
		t.Fatalf("a name record restricts its model: %s", got)
	}
}

func TestSyncBindsModelsToGuides(t *testing.T) {
	h := newHarness(t)
	h.file("workflows/a-krea.json", `{"studio":{"id":"a-krea","kind":"image","family":"krea2"},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"krea"}}}}`)
	h.file("workflows/b-krea-turbo.json", `{"studio":{"id":"b-krea-turbo","kind":"image","family":"krea2"},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"krea-turbo"}}}}`)
	h.file("workflows/c-own.json", `{"studio":{"id":"c-own","kind":"image","family":"krea2"},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"own"}}}}`)
	h.file("workflows/d-unbound.json", `{"studio":{"id":"d-unbound","kind":"video"},
		"graph":{"1":{"class_type":"RadianceVideoGenerate","inputs":{"model":"unbound"}}}}`)
	h.file("guides/prompting.json", `{"reviewed_on":"2026-11-01","packs":{"krea2":{"name":"Krea 2"},"other":{"name":"Other"}},
		"families":{"krea2":{"image":"krea2"}},"profiles":{"custom:c-own":{"pack":"other"}},"negatives":{},"variants":{},"meta":{}}`)
	h.sync()
	// As an earlier mapping left legacy's bindings, as a guide.
	h.edit(`INSERT INTO library_items VALUES (0,'guides','legacy:_bindings','Legacy Guide Bindings','','{}',1,1)`)
	h.syncer.fingerprint = ""
	h.sync()
	bindings := `SELECT group_concat(id||'='||(data->>'guide'),' ') FROM (SELECT * FROM library_items WHERE kind='guide-bindings' AND data->>'model'=id ORDER BY id)`
	if got := h.next(bindings); got != "krea=legacy:krea2 krea-turbo=legacy:krea2 own=legacy:other" {
		t.Fatalf("guide bindings: %s", got)
	}
	if got := h.next(`SELECT group_concat(id) FROM (SELECT id FROM library_items WHERE kind='guides' ORDER BY id)`); got != "legacy:krea2,legacy:other" {
		t.Fatalf("guides: %s", got)
	}
}

func TestSyncImportsComparisons(t *testing.T) {
	h := newHarness(t)
	h.item("g1", `"jobId":"j1","index":0,"title":"Greenhouse"`)
	h.item("g2", `"jobId":"j2","index":0`)
	h.item("g3a", `"jobId":"j3","index":0`)
	h.item("g3b", `"jobId":"j3","index":1`)
	h.item("failed", `"jobId":"j4","status":"failed"`)
	h.legacy(`INSERT INTO studio_gallery VALUES ('lost','{"id":"lost","ownerId":"owner","jobId":"j5","type":"image","status":"done",
		"url":"/comfy/view?type=media&filename=lost.png"}')`)
	// c3's variants were deleted or failed in legacy, which hides it; c4's second is a finished
	// result Studio lacks; c5 has one result left.
	h.legacy(fmt.Sprintf(`INSERT INTO studio_documents VALUES ('comparisons','[
		{"id":"c1","ownerId":"owner","createdAt":"2026-11-01T00:00:00Z","title":"Compare","seed":"","jobIds":["j1","j2"],"labels":["Krea","Flux"],"vote":"j2"},
		{"id":"c2","ownerId":"owner","title":"Red Fox","seed":"1","jobIds":["j1","j3"],"itemIds":["g1","g3b"],"vote":null},
		{"id":"c3","ownerId":"owner","seed":"","jobIds":["j0","j4"],"vote":null},
		{"id":"c4","ownerId":"owner","seed":"","jobIds":["j1","j5"],"vote":null},
		{"id":"c5","ownerId":"owner","seed":"","jobIds":["j1","j0"],"vote":null}]'),
		('comparison-ratings:%x','{"c2":"liked"}')`, sha256.Sum256([]byte("owner"))))
	stats := h.sync().Stats
	mismatches := map[string][]string{"comparison without two imported variants": {"c4"}, "media file missing": {"lost"},
		"unresolved comparison variant": {"c4: job j5, item "}}
	if !reflect.DeepEqual(stats.MismatchKeys, mismatches) || stats.MismatchCount() != 3 || stats.Info["comparison variant gone from legacy"] != 3 ||
		stats.Info["comparison with no variant left"] != 1 || stats.Info["comparison with one variant left"] != 1 {
		t.Fatalf("comparison mismatches: %+v", stats)
	}
	comparisons := `SELECT group_concat(c.legacy_key||' '||c.title||' '||c.rating||' '||coalesce(w.legacy_key,'-')||' '||
		(SELECT group_concat(v.label||':'||m.legacy_key) FROM comparison_variants v JOIN media m ON m.id=v.media_id WHERE v.comparison_id=c.id),
		' | ') FROM (SELECT * FROM comparisons ORDER BY legacy_key) c LEFT JOIN media w ON w.id=c.winner_id`
	if got := h.next(comparisons); got != "c1 Greenhouse neutral g2 Krea:g1,Flux:g2 | c2 Red Fox like - :g1,:g3b" {
		t.Fatalf("comparisons: %s", got)
	}
	if got := h.next(`SELECT group_concat(legacy_key) FROM (SELECT legacy_key FROM media WHERE id IN (SELECT media_id FROM compared_media) ORDER BY legacy_key)`); got != "g1,g2,g3b" {
		t.Fatalf("compared media: %s", got)
	}

	h.edit(`UPDATE comparisons SET title='Next Title' WHERE legacy_key='c1'`)
	h.legacy(`UPDATE studio_documents SET value=json_remove(value,'$[1]') WHERE name='comparisons'`)
	h.sync()
	if got := h.next(`SELECT group_concat(legacy_key||' '||title) FROM comparisons`); got != "c1 Next Title" {
		t.Fatalf("after legacy removed one: %s", got)
	}
}

func TestSyncImportsUpscales(t *testing.T) {
	h := newHarness(t)
	h.file("media/b.png", "upscaled")
	h.item("big", `"upscaleActive":true,"upscale":{"status":"done","url":"/comfy/view?type=media&filename=b.png","width":4096,"height":4096,
		"engine":"seedvr2","quality":"high","scale":2}`)
	h.sync()
	h.syncer.fingerprint = ""
	h.sync()
	upscale := `SELECT u.legacy_key||' '||u.hidden||' '||(u.parent_id=o.id)||' '||u.width||' '||(u.params->>'$.upscale.engine')
		FROM media o JOIN media u ON u.id=o.upscale_id WHERE o.legacy_key='big'`
	if got := h.next(upscale); got != "big#upscale 1 1 4096 seedvr2" {
		t.Fatalf("upscale: %s", got)
	}
	if got := h.next(`SELECT count(*) FROM media WHERE legacy_key LIKE 'big%'`); got != "2" {
		t.Fatalf("media of the upscaled row: %s", got)
	}

	h.item("big", `"upscale":{"status":"failed"}`)
	h.sync()
	if got := h.next(`SELECT coalesce(upscale_id,0)||' '||(SELECT count(*) FROM media WHERE legacy_key='big#upscale') FROM media WHERE legacy_key='big'`); got != "0 0" {
		t.Fatalf("upscale legacy no longer has: %s", got)
	}
}

func TestLegacyChangeStylesTakeTheirGroups(t *testing.T) {
	source := fstest.MapFS{"prompt-styles.json": {Data: []byte(`{"styles":[
		{"id":"relight","kind":"change","label":"Relight"},
		{"id":"undress","kind":"change","label":"Undress","group":"Style"},
		{"id":"mine","kind":"change","label":"Mine"},
		{"id":"natural","kind":"improve","label":"Natural"}]}`)}}
	entries, err := (&importer{}).collectionFile(source, "styles", "prompt-styles.json", "styles")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, e := range entries {
		var data struct{ Group string }
		if err := json.Unmarshal(e.Data, &data); err != nil {
			t.Fatal(err)
		}
		got[e.ID] = data.Group
	}
	want := map[string]string{"legacy:change:relight": "Lighting & Weather", "legacy:change:undress": "Style",
		"legacy:change:mine": "", "legacy:improve:natural": ""}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("legacy change style groups: %v", got)
	}
}

func TestLegacyLoraCatalogueNamesRadianceAdapters(t *testing.T) {
	source := fstest.MapFS{"library/catalogue.json": {Data: []byte(`{"version":1,"entries":{
		"loras/canon_krea2.safetensors":{"folder":"loras","file":"canon_krea2.safetensors","title":"Canon UltraReal",
			"description":"Film look","families":["krea2"],"triggers":["canon"],"strength":{"default":0.8,"min":0.2,"max":1.2},
			"links":{"civitaiCom":"https://civitai.com/models/1"},"source":{"provider":"civitai","modelId":1,"versionId":5,"fileId":9}},
		"loras/plain.safetensors":{"folder":"loras","file":"plain.safetensors","families":["wan21","wan22_14b"]},
		"checkpoints/base.safetensors":{"folder":"checkpoints","file":"base.safetensors","title":"Base"}}}`)}}
	entries, err := (&importer{}).loraEntries(source)
	if err != nil {
		t.Fatal(err)
	}
	got := []string{}
	for _, e := range entries {
		got = append(got, fmt.Sprintf("%s %s=%s %q %s", e.Kind, e.ID, e.Name, e.Description, e.Data))
	}
	want := []string{`loras canon_krea2=Canon UltraReal "Film look" {"family":"krea2","modelId":1,"source":"https://civitai.com/models/1","strength":0.8,"strengthRange":[0.2,1.2],"triggers":["canon"],"versionId":5}`,
		`loras plain=Plain "" {}`}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("legacy LoRA records:\n%s", strings.Join(got, "\n"))
	}
}

func TestSyncImportsResultLinksAsShares(t *testing.T) {
	h := newHarness(t)
	h.item("first", `"jobId":"job","index":0`)
	// Legacy reads an output's index with Number, so a float or string form names the same output.
	h.item("second", `"jobId":"job","index":1.0`)
	h.item("third", `"jobId":"job","index":"2"`)
	h.item("between", `"jobId":"job","index":2.5`)
	h.legacy(`CREATE TABLE studio_mcp_links (id TEXT PRIMARY KEY,key TEXT NOT NULL,value TEXT NOT NULL);
		INSERT INTO studio_mcp_links VALUES
		('Output0001','k','{"audience":"https://studio.example","owner":"owner","jobId":"job","index":1}'),
		('Output0002','k','{"audience":"https://studio.example","owner":"owner","jobId":"job","index":2}'),
		('JobPage001','k','{"audience":"https://studio.example","owner":"owner","jobId":"job","page":true}'),
		('ItemLink01','k','{"audience":"https://studio.example","owner":"owner","item":"r3"}'),
		('AllLinks01','k','{"audience":"https://studio.example","owner":"owner","all":true,"scope":"s"}'),
		('Member0001','k','{"audience":"https://studio.example","owner":"member","jobId":"job","index":1}'),
		('Stranger01','k','{"audience":"https://studio.example","owner":"stranger","item":"r3"}');`)
	first := h.sync()
	if first.Stats.Shares != 4 || first.Stats.Skipped != 0 || first.Stats.Info["result link to several results"] != 1 ||
		first.Stats.Info["result link to media not in Studio"] != 1 || first.Stats.Info["result link owner missing from accounts"] != 1 {
		t.Fatalf("first sync: %+v", first.Stats)
	}
	shared := func(token string) string {
		t.Helper()
		item, err := h.db.SharedMedia(t.Context(), token)
		if errors.Is(err, sql.ErrNoRows) {
			return ""
		}
		if err != nil {
			t.Fatal(err)
		}
		return h.next(fmt.Sprintf(`SELECT legacy_key||' '||(SELECT legacy_id FROM accounts WHERE id=account_id) FROM media WHERE id=%d`, item.ID))
	}
	for token, want := range map[string]string{"Output0001": "second owner", "Output0002": "third owner", "JobPage001": "first owner", "ItemLink01": "r3 owner", "AllLinks01": "", "Member0001": ""} {
		if got := shared(token); got != want {
			t.Fatalf("%s shares %q, want %q", token, got, want)
		}
	}

	// A share revoked in Studio stays revoked; one whose legacy link is gone goes.
	owner, _ := strconv.ParseInt(h.next(`SELECT id FROM accounts WHERE legacy_id='owner'`), 10, 64)
	item, _ := strconv.ParseInt(h.next(`SELECT id FROM media WHERE legacy_key='second'`), 10, 64)
	if err := h.db.RevokeShare(t.Context(), owner, item, "legacy:Output0001"); err != nil {
		t.Fatal(err)
	}
	h.legacy(`DELETE FROM studio_mcp_links WHERE id='ItemLink01'`)
	if again := h.sync(); again.Stats.Shares != 3 || again.Stats.Removed != 1 {
		t.Fatalf("second sync: %+v", again.Stats)
	}
	if shared("Output0001") != "" || shared("ItemLink01") != "" || shared("JobPage001") != "first owner" {
		t.Fatal("a revoked share came back or a gone link stayed")
	}
}

func TestSyncSkipsUnreadableLibraryRecords(t *testing.T) {
	h := newHarness(t)
	h.item("odd", `"width":"wide"`)
	h.file("workflows/linked.json", `{"studio":{"id":"linked","kind":"image"},"graph":{
		"4":{"class_type":"UNETLoader","inputs":{"unet_name":"base"}},
		"8":{"class_type":"RadianceImageGenerate","inputs":{"model":["4",0]}},
		"9":{"class_type":"RadianceImageGenerate","inputs":{"model":"linked-model"}}}}`)
	h.file("workflows/link-only.json", `{"studio":{"id":"link-only","kind":"image"},
		"8":{"class_type":"RadianceImageGenerate","inputs":{"model":["4",0]}}}`)
	h.file("templates.json", `[{"id":"keep","name":"Keep"},{"id":"gone","name":"Gone"}]`)
	first := h.sync()
	if first.Stats.Mismatches["invalid gallery record: width is string"] != 1 {
		t.Fatalf("gallery record of another shape: %+v", first.Stats.Mismatches)
	}
	items := `SELECT group_concat(kind||' '||id,', ') FROM (SELECT * FROM library_items WHERE kind<>'templates' OR id NOT LIKE 'legacy:instruction:%' ORDER BY kind,id)`
	if got := h.next(items); got != "models linked-model, profiles legacy:link-only, profiles legacy:linked, styles legacy:natural, templates legacy:gone, templates legacy:keep" {
		t.Fatalf("Library from linked graphs: %s", got)
	}

	// Unreadable files and records are passed over and Studio keeps its copies; the rest still syncs.
	h.file("prompt-styles.json", `{"styles":[`)
	h.file("templates.json", `[{"id":"keep","name":7},{"id":"new","name":"New"}]`)
	h.file("workflows/broken.json", `{"studio":{"id":5}}`)
	if err := os.Remove(filepath.Join(h.from, "workflows/link-only.json")); err != nil {
		t.Fatal(err)
	}
	second := h.sync()
	for _, reason := range []string{"invalid legacy Library file: prompt-styles.json", "invalid legacy Library record: templates",
		"invalid legacy Library record: profiles"} {
		if second.Stats.Mismatches[reason] != 1 {
			t.Fatalf("%s: %+v", reason, second.Stats.Mismatches)
		}
	}
	if got := h.next(items); got != "models linked-model, profiles legacy:link-only, profiles legacy:linked, styles legacy:natural, templates legacy:keep, templates legacy:new" {
		t.Fatalf("Library after unreadable records: %s", got)
	}
}

func TestSyncCivitaiImports(t *testing.T) {
	h := newHarness(t)
	h.legacy(`INSERT INTO studio_gallery VALUES
		('c1','{"id":"civitai:123","ownerId":"owner","type":"image","status":"done","url":"/api/presets/123/media"}'),
		('c2','{"id":"civitai:456","ownerId":"member","type":"video","status":"done","url":"/api/presets/456/media"}'),
		('c3','{"id":"civitai:7","ownerId":"owner","type":"image","status":"done","url":"/api/presets/8/media"}')`)
	h.file("imported-images/123.png", "image")
	h.file("imported-images/456.mp4", "video")
	h.file("imported-images/8.png", "other")

	// A cutover copies them; a sync references them where they lie.
	copied, err := Run(t.Context(), h.from, t.TempDir(), false, io.Discard)
	if err != nil || copied.Media != 10 || copied.Mismatches["invalid media reference or file"] != 1 {
		t.Fatalf("cutover: %+v %v", copied, err)
	}
	if synced := h.sync(); synced.Stats.Media != 10 || synced.Stats.Mismatches["invalid media reference or file"] != 1 {
		t.Fatalf("sync: %+v", synced.Stats)
	}
	for key, want := range map[string]string{"c1": "image", "c2": "video"} {
		var item store.Media
		if err := h.db.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `SELECT path,(SELECT legacy_id FROM accounts WHERE id=account_id) FROM media WHERE legacy_key=?`, key).
				Scan(&item.Path, &item.Kind)
		}); err != nil {
			t.Fatal(err)
		}
		file, err := h.syncer.files.Open(item, false)
		if err != nil {
			t.Fatalf("%s at %s: %v", key, item.Path, err)
		}
		data, _ := io.ReadAll(file)
		file.Close()
		if string(data) != want || item.Kind != map[string]string{"c1": "owner", "c2": "member"}[key] {
			t.Fatalf("%s serves %q to %s", key, data, item.Kind)
		}
	}
}

func TestFingerprintCoversOnlyLibraryFiles(t *testing.T) {
	h := newHarness(t)
	current := func() string {
		t.Helper()
		out, err := fingerprint(h.from)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	start := current()
	// Legacy writes these beside its database for every gallery row; the pass reads none of them.
	for _, name := range []string{".thumbnails/a.webp", ".video-previews/a.mp4", "exports/a.zip", "imported-images/1.png", "media/b.png"} {
		h.file(name, "x")
	}
	if current() != start {
		t.Fatal("fingerprint covers files the pass does not read")
	}
	for _, name := range []string{"guides/prompting.json", "history/prompt-instructions/a/1.json", "library/catalogue.json", "presets.json", "prompt-styles.json", "templates.json", "workflows/a.json"} {
		before := current()
		h.file(name, "changed")
		if current() == before {
			t.Fatalf("fingerprint misses %s", name)
		}
	}
}

func TestSyncRewritesOnlyChangedRowsWithoutThumbnails(t *testing.T) {
	h := newHarness(t)
	h.item("first", `"jobId":"job","index":0`)
	h.item("second", `"jobId":"job","index":1`)
	h.sync()
	hashes := `SELECT group_concat(legacy_key||'='||legacy_hash,' ') FROM (SELECT * FROM media ORDER BY legacy_key)`
	before := h.next(hashes)

	bin := t.TempDir()
	calls := filepath.Join(bin, "calls")
	script := "#!/bin/sh\nfor a do :; done\necho run >> " + calls + "\nprintf thumb > \"$a\"\n"
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	h.item("second", `"jobId":"job","index":1.0`)
	h.sync()
	if _, err := os.Stat(calls); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a changed index remade an existing thumbnail: %v", err)
	}
	after := h.next(hashes)
	var changed []string
	for n, pair := range strings.Fields(after) {
		if pair != strings.Fields(before)[n] {
			changed = append(changed, pair[:strings.Index(pair, "=")])
		}
	}
	if !slices.Equal(changed, []string{"second"}) {
		t.Fatalf("rewrote %v", changed)
	}
}

func TestGuidePacksBecomeInstructions(t *testing.T) {
	e, err := guideEntry("h3", []byte(`{"name":"H3","summary":"Timeline prompts.","rules":["Write in English."],"default_mode":"text",
		"modes":{"refs":{"name":"References","rules":["Cite each reference."]},
		"text":{"name":"Text","summary":"From text.","rules":["Use sections."],"pitfalls":["No shot lists."],"example":"[Shot 1] A cat.","frame_example":"[Shot 1] The cat in <Picture 1>."}},
		"sampling":["24 fps."],"sources":["https://example.com"]}`))
	if err != nil {
		t.Fatal(err)
	}
	want := "Timeline prompts.\n\nRules:\n- Write in English.\n\nText mode. From text.\n\nText rules:\n- Use sections.\n\nText pitfalls:\n- No shot lists." +
		"\n\nExample:\n[Shot 1] A cat.\n\nExample from a pinned frame:\n[Shot 1] The cat in <Picture 1>.\n\nReferences mode.\n\nReferences rules:\n- Cite each reference."
	var data struct{ Instruction string }
	if json.Unmarshal(e.Data, &data) != nil || data.Instruction != want || e.Name != "H3" || !e.Uncensored {
		t.Fatalf("guide %s: %q", e.Name, data.Instruction)
	}
}

// Legacy kept guide packs as free-form JSON: an AI draft's sampling is an object, an edited pack
// may hold a rule as a string or an example as an object, and a pack may hold no guidance.
func TestSyncImportsGuidePacksOfEveryLegacyShape(t *testing.T) {
	h := newHarness(t)
	drafted := `{"name":"Moss","summary":"Plain scenes.","patterns":["Subject, then setting."],"rules":["Name the light."],
		"sampling":{"cfg":1,"steps":8},"pitfalls":["Tag lists."],"example":"A fern at dawn.",
		"negative":{"effect":"none"},"sources":["https://example.com"]}`
	edited := `{"name":"Moss","summary":"Plain scenes.","rules":"Name the light.","example":{"prompt":"A fern."}}`
	h.file("guides/prompting.json", `{"packs":{"moss":`+edited+`,"blank":{},
		"minimax-h3-image":{"name":"MiniMax H3","summary":"Timeline prompts.","default_mode":"text","sampling":{"fps":24},
			"modes":{"frame":{"name":"Frame","rules":"Keep the pinned frame.","frame_example":"[Shot 1] <Picture 1> turns."},
			"text":{"name":"Text","rules":["Use sections."],"example":{"shots":["[Shot 1] A cat."]}}}}}}`)
	for n, pack := range []string{drafted, `{}`, edited} {
		h.file(fmt.Sprintf("history/guides/moss/%d.json", n+1), fmt.Sprintf(`{"packId":"moss","version":%d,"at":"2026-01-0%dT00:00:00.000Z","pack":%s}`,
			n+1, n+1, pack))
	}
	got := h.sync().Stats
	if len(got.Mismatches) != 0 || got.Info["empty legacy guide"] != 1 || got.Info["empty legacy guide version"] != 1 {
		t.Fatalf("sync: %+v %+v", got.Mismatches, got.Info)
	}
	versions := `SELECT group_concat(version||'='||(data->>'instruction'),' | ') FROM
		(SELECT * FROM library_item_versions WHERE id='legacy:moss' ORDER BY version)`
	if got := h.next(versions); got != "1=Plain scenes.\n\nPatterns:\n- Subject, then setting.\n\nRules:\n- Name the light.\n\nPitfalls:\n- Tag lists."+
		"\n\nExample:\nA fern at dawn. | 2=Plain scenes.\n\nRules:\n- Name the light.\n\nExample:\n{\"prompt\":\"A fern.\"}" {
		t.Fatalf("versions: %q", got)
	}
	if got := h.next(`SELECT data->>'instruction' FROM library_items WHERE id='legacy:minimax-h3-image'`); got != "Timeline prompts."+
		"\n\nText mode.\n\nText rules:\n- Use sections.\n\nExample:\n{\"shots\":[\"[Shot 1] A cat.\"]}"+
		"\n\nFrame mode.\n\nFrame rules:\n- Keep the pinned frame.\n\nExample from a pinned frame:\n[Shot 1] <Picture 1> turns." {
		t.Fatalf("minimax-h3-image: %q", got)
	}
	if got := h.next(`SELECT count(*) FROM library_items WHERE id='legacy:blank'`); got != "0" {
		t.Fatalf("blank guide imported: %s", got)
	}
}

func TestSyncImportsGuideVersions(t *testing.T) {
	h := newHarness(t)
	h.file("guides/prompting.json", `{"packs":{"krea2":{"name":"Krea 2","text":"four"}}}`)
	h.sync()
	// A Studio edit made before legacy's versions arrive.
	h.edit(`UPDATE library_items SET data='{"instruction":"five"}',version=version+1 WHERE id='legacy:krea2'`)
	for n, text := range []string{"one", "two", "three", "four"} {
		h.file(fmt.Sprintf("history/guides/krea2/%d.json", n+1), fmt.Sprintf(`{"packId":"krea2","version":%d,"at":"2026-01-0%dT00:00:00.000Z",
			"pack":{"name": "Krea 2", "text": %q}}`, n+1, n+1, text))
	}
	h.file("history/guides/_bindings/1.json", `{"packId":"_bindings","version":1,"at":"2026-01-01T00:00:00.000Z","bindings":{}}`)
	versions := `SELECT group_concat(version||'='||(data->>'instruction')||'@'||saved_at,' ') FROM
		(SELECT * FROM library_item_versions WHERE id='legacy:krea2' ORDER BY version)`
	day := func(n int) string {
		return strconv.FormatInt(time.Date(2026, 1, n, 0, 0, 0, 0, time.UTC).UnixMilli(), 10)
	}
	for range 2 {
		h.syncer.fingerprint = ""
		h.sync()
		got := h.next(versions)
		if want := "1=one@" + day(1) + " 2=two@" + day(2) + " 3=three@" + day(3) + " 4=four@" + day(4) + " 5=five@"; !strings.HasPrefix(got, want) {
			t.Fatalf("versions: %s", got)
		}
	}
	h.edit(`UPDATE library_items SET data='{"instruction":"six"}',version=version+1 WHERE id='legacy:krea2'`)
	if got := h.next(`SELECT max(version)||' '||count(*) FROM library_item_versions WHERE id='legacy:krea2'`); got != "6 6" {
		t.Fatalf("later edit: %s", got)
	}
}

func TestSyncDatesModelsFromTheirProfiles(t *testing.T) {
	h := newHarness(t)
	profile := func(name string, steps int) string {
		return fmt.Sprintf(`{"studio":{"id":"moss","name":%q,"kind":"image","defaults":{"steps":%d}},
			"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"moss"}}}}`, name, steps)
	}
	h.file("workflows/moss.json", profile("Moss · 8 Steps", 8))
	h.file("workflows/flux.json", `{"studio":{"id":"flux","name":"Flux","kind":"image"},
		"graph":{"1":{"class_type":"RadianceImageGenerate","inputs":{"model":"flux"}}}}`)
	h.file("workflows/.studio-meta.json", `{"flux":{"editedAt":"2026-02-01T00:00:00.000Z"}}`)
	for n, steps := range []int{4, 8} {
		text, _ := json.Marshal(profile(fmt.Sprintf("Moss · %d Steps", steps), steps))
		h.file(fmt.Sprintf("history/profiles/moss/%d.json", n+1), fmt.Sprintf(`{"id":"moss","version":%d,"at":"2026-01-0%dT00:00:00.000Z","text":%s}`, n+1, n+1, text))
	}
	day := func(month, n int) string {
		return strconv.FormatInt(time.Date(2026, time.Month(month), n, 0, 0, 0, 0, time.UTC).UnixMilli(), 10)
	}
	versions := `SELECT group_concat(id||' '||version||'='||coalesce(data->>'$.defaults.num_inference_steps','')||'@'||saved_at,', ') FROM
		(SELECT * FROM library_item_versions WHERE kind='models' ORDER BY id,version)`
	for range 2 {
		h.syncer.fingerprint = ""
		h.sync()
		if got, want := h.next(versions), "flux 1=@"+day(2, 1)+", moss 1=4@"+day(1, 1)+", moss 2=8@"+day(1, 2); got != want {
			t.Fatalf("model versions: %s, want %s", got, want)
		}
	}
}

func TestSyncImportsCivitaiPages(t *testing.T) {
	h := newHarness(t)
	h.legacy(`UPDATE studio_documents SET value=json_set(value,'$.civitaiBookmarks',json('[
		{"id":"c1","name":"Moss''s Models","path":"/models?sort=Newest&period=AllTime&username=moss"},
		{"id":"c2","name":"Models · \"gum\" · LoRAs","path":"/models?query=gum&types=LORA"},
		{"id":"c3","name":"One Model","path":"/models/42"},
		{"id":"c4","name":"Images · #moss","path":"/images?tag=moss&tagId=77"}]')) WHERE name='preferences:owner'`)
	pages := `SELECT group_concat(id||' '||name||' '||path,' | ') FROM (SELECT * FROM civitai_pages ORDER BY id)`
	for range 2 {
		if stats := h.sync().Stats; !reflect.DeepEqual(stats.MismatchKeys["invalid Civitai page"], []string{"preferences:owner: c3"}) {
			t.Fatalf("invalid page: %+v", stats)
		}
		if got := h.next(pages); got != `c1 Moss's Models /models?sort=Newest&period=AllTime&username=moss | c2 Models · "gum" · LoRAs /models?query=gum&types=lora | c4 Images · #moss /images?tag=moss&tagId=77` {
			t.Fatalf("pages: %s", got)
		}
	}
	h.edit(`UPDATE civitai_pages SET name='Moss' WHERE id='c1'`)
	h.sync()
	if got := h.next(`SELECT name FROM civitai_pages WHERE id='c1'`); got != "Moss" {
		t.Fatalf("unchanged legacy overwrote Studio's rename: %s", got)
	}
}
