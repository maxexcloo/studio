package store

import (
	"database/sql"
	"encoding/json"
	"slices"
	"testing"
)

// The migration reads each item's params, in every shape Studio and its imports wrote, into typed
// settings and a fallback, keeps the metadata of items no job made, and leaves media_loras to Go.
func TestMigrationTypesMediaSettings(t *testing.T) {
	ctx := t.Context()
	media := func(params string, job string) string {
		return `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,job_id)
			VALUES (1,'image','a.png',64,48,0,'image/png','a gum tree','fixture','` + params + `','',0,` + job + `)`
	}
	file := databaseBefore(t, "056",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		"INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'image','fixture','{}','done',0,0)",
		// 1: a result as queue.result wrote it, with references, chosen triggers and a fallback.
		media(`{"prompt":"ohwx, a gum tree","negative_prompt":"blur","n":2,"size":"1024x768","seed":18446744073709551615,
			"num_inference_steps":8,"guidance_scale":3.5,"sampler":"euler","served":"fixture-fast","loras":["ink:0.8","glow"],
			"loraTriggers":{"ink":["ohwx"]},"referenceIds":[1,2],"referenceRoles":["reference",""],
			"fallbackFrom":{"message":"Cloud limit reached, ran locally on fixture"}}`, "1"),
		// 2-4: LoRAs as objects, as a map of strengths and alone, with legacy fallbacks.
		media(`{"loras":[{"name":"film-grain","strength":0.5},{"name":"off","enabled":false},{"name":"weighted","weight":0.7}],
			"fallbackFrom":{"provider":"xai","model":"grok-imagine-image","reason":"Content moderated"}}`, "1"),
		media(`{"loras":{"watercolour":0.6,"muted":0},"fallbackFrom":{"model":"grok-imagine-video"}}`, "1"),
		media(`{"lora":"film-grain:0.5","seconds":"5","fallbackFrom":"odd"}`, "1"),
		// 5: a cloud result; 6: an upload with its AI metadata, file name and legacy timing.
		media(`{"prompt":"surf","aspect_ratio":"16:9","duration":6,"quality":"high"}`, "1"),
		media(`{"fileName":"gum.png","metadata":"Automatic1111","model_name":"sdxl","negative_prompt":"blur","seed":99,
			"timing":{"queuedAt":1,"startedAt":2,"finishedAt":3}}`, "NULL"))
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	items := make([]Media, 7)
	for id := int64(1); id <= 6; id++ {
		if items[id], err = db.Media(ctx, 1, id); err != nil {
			t.Fatal(err)
		}
	}
	s := items[1].Settings
	if s.Negative != "blur" || *s.Count != 2 || s.Size != "1024x768" || *s.Seed != 18446744073709551615 || *s.Steps != 8 ||
		*s.Guidance != 3.5 || s.Sampler != "euler" || s.Served != "fixture-fast" || items[1].SourceMetadata != nil ||
		!slices.EqualFunc(s.LoRAs, []LoRA{{"ink", 0.8, []string{"ohwx"}}, {"glow", 1, nil}}, sameLoRA) ||
		!slices.Equal(s.References, []Reference{{1, "reference"}, {2, "reference"}}) ||
		items[1].Fallback != "Cloud limit reached, ran locally on fixture" {
		t.Fatalf("a result's settings were not typed: %+v %+v", items[1], s)
	}
	for i, want := range []struct {
		loras    []LoRA
		fallback string
	}{
		2: {[]LoRA{{"film-grain", 0.5, nil}, {"weighted", 0.7, nil}}, "Ran locally instead of grok-imagine-image: Content moderated"},
		3: {[]LoRA{{"watercolour", 0.6, nil}}, "Ran locally instead of grok-imagine-video"},
		4: {[]LoRA{{"film-grain", 0.5, nil}}, ""},
	} {
		if i > 1 && (!slices.EqualFunc(items[i].Settings.LoRAs, want.loras, sameLoRA) || items[i].Fallback != want.fallback) {
			t.Fatalf("item %d's LoRAs or fallback: %+v %q", i, items[i].Settings.LoRAs, items[i].Fallback)
		}
	}
	if *items[4].Settings.Seconds != 5 || *items[5].Settings.Seconds != 6 || items[5].Settings.Aspect != "16:9" || items[5].Settings.Quality != "high" {
		t.Fatalf("lengths or cloud settings: %+v %+v", items[4].Settings, items[5].Settings)
	}
	var metadata struct{ FileName, Metadata string }
	upload := items[6]
	if json.Unmarshal(upload.SourceMetadata, &metadata) != nil || metadata.FileName != "gum.png" || metadata.Metadata != "Automatic1111" ||
		upload.Settings.Negative != "blur" || *upload.Settings.Seed != 99 {
		t.Fatalf("an upload's metadata: %s %+v", upload.SourceMetadata, upload.Settings)
	}
	if timing, err := db.MediaTiming(ctx, 1, 6); err != nil || timing == nil || timing.FinishedAt != 3 {
		t.Fatalf("an upload's legacy timing: %+v %v", timing, err)
	}
	var loras []string
	rows, err := db.read.QueryContext(ctx, "SELECT name FROM media_loras ORDER BY name")
	if err != nil {
		t.Fatal(err)
	}
	if loras, err = Collect(rows, func(rows *sql.Rows) (string, error) {
		var name string
		return name, rows.Scan(&name)
	}); err != nil || !slices.Equal(loras, []string{"film-grain", "film-grain", "glow", "ink", "watercolour", "weighted"}) {
		t.Fatalf("media_loras before and after: %v %v", loras, err)
	}
	// A new item records its LoRAs as it is saved.
	item := Media{AccountID: 1, Kind: "image", Path: "b.png", MIME: "image/png", Settings: Settings{LoRAs: []LoRA{{Name: "fresh", Strength: 1}}}}
	if err := db.Write(ctx, func(tx *sql.Tx) error { return insertMedia(ctx, tx, &item) }); err != nil {
		t.Fatal(err)
	}
	var fresh int
	if err := db.read.QueryRowContext(ctx, "SELECT count(*) FROM media_loras WHERE media_id = ? AND name = 'fresh'", item.ID).Scan(&fresh); err != nil || fresh != 1 {
		t.Fatalf("a new item's LoRA was not recorded: %d %v", fresh, err)
	}
}

func sameLoRA(a, b LoRA) bool {
	return a.Name == b.Name && a.Strength == b.Strength && slices.Equal(a.Triggers, b.Triggers)
}
