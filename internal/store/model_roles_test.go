package store_test

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// The old model settings carry over: what each account's work ran on is what it runs on still.
func TestModelSettingsBecomeRoles(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "168",
		`INSERT INTO accounts(id,subject,name,role) VALUES (1,'a','A','administrator'),(2,'b','B','user'),(3,'c','C','administrator')`,
		`INSERT INTO studio_settings(key,value) VALUES
			('assistant.model','"local-text"'),('assistant.away-model','"small-text"'),('plugins.dream.writer-model','"writer"'),('plugins.dream.models','["m"]'),
			('work','{"imageModel":"quality","imageModelFast":"draft","imageModelFastUncensored":"draft-open","imageModelQuality":"fine","videoModel":"","textModel":"cloud/text","textModelUncensored":"cloud/open","imageCount":4,"videoSeconds":8}')`,
		`INSERT INTO account_preferences VALUES
			(1,'{"chatModel":"sticky","imageModel":"mine","upscaleEngine":"up"}'),
			(2,'{"imageModelQuality":"own-fine","textModel":"own-text","textModelUncensored":"own-open"}')`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for key, want := range map[string]string{
		"models.image-fast": "draft", "models.image-quality": "fine", "models.video-fast": "", "models.text": "cloud/text", "models.background-text": "small-text",
		"assistant.model": "", "assistant.away-model": "", "plugins.dream.writer-model": "",
	} {
		var got string
		if _, err := db.Settings.Setting(ctx, key, &got); err != nil || got != want {
			t.Errorf("%s is %q, want %q: %v", key, got, want, err)
		}
	}
	var dreams []string
	if _, err := db.Settings.Setting(ctx, "plugins.dream.models", &dreams); err != nil || len(dreams) != 1 {
		t.Errorf("Dream's list went before Library read it: %v, %v", dreams, err)
	}
	var versions []struct{ Kind, Model, Version string }
	if _, err := db.Settings.Setting(ctx, "model-versions", &versions); err != nil || len(versions) != 2 {
		t.Errorf("versions are %+v: %v", versions, err)
	}
	if work, _, err := db.Settings.Work(ctx); err != nil || work.ImageCount != 4 || work.VideoSeconds != 8 {
		t.Errorf("work is %+v: %v", work, err)
	}
	for id, want := range map[int64]string{
		// A standard model of its own isn't given up for Studio's uncensored one.
		1: `{"imageModel":"mine","upscaleEngine":"up"}`,
		// Studio's Image Model was Quality, whose model it had chosen. Its uncensored choice waits on access as it did.
		2: `{"imageModel":"own-fine","textModel":"own-text","preferUncensored":true}`,
		3: `{"imageModel":"quality","preferUncensored":true}`,
	} {
		var raw string
		if err := db.ReadDB.QueryRowContext(ctx, "SELECT value FROM account_preferences WHERE account_id=?", id).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var got, wanted map[string]any
		if json.Unmarshal([]byte(raw), &got) != nil || json.Unmarshal([]byte(want), &wanted) != nil {
			t.Fatal(raw)
		}
		a, _ := json.Marshal(got)
		b, _ := json.Marshal(wanted)
		if string(a) != string(b) {
			t.Errorf("account %d has %s, want %s", id, a, b)
		}
	}
}

// A database that chose no models gets none, and nothing left over.
func TestNoModelSettingsStayUnset(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, testsqlite.DatabaseBefore(t, "168", `INSERT INTO accounts(id,subject,name,role) VALUES (1,'a','A','administrator')`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var settings, prefs int
	if err := db.ReadDB.QueryRowContext(ctx, `SELECT (SELECT count(*) FROM studio_settings WHERE key GLOB 'model*'), (SELECT count(*) FROM account_preferences WHERE value<>'{}')`).Scan(&settings, &prefs); err != nil || settings != 0 || prefs != 0 {
		t.Errorf("%d settings and %d preferences: %v", settings, prefs, err)
	}
}
