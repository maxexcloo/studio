package store

import (
	"maps"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
)

// pluginsBefore migrates a plugin's migration directory only up to the file whose name starts with
// before, or all of it when before is empty.
func pluginsBefore(t *testing.T, db *Store, plugin, dir, before string) {
	t.Helper()
	files, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	set := fstest.MapFS{}
	for _, file := range files {
		if before != "" && file.Name() >= before {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, file.Name()))
		if err != nil {
			t.Fatal(err)
		}
		set[file.Name()] = &fstest.MapFile{Data: data}
	}
	if err := db.MigratePlugin(t.Context(), plugin, set); err != nil {
		t.Fatalf("%s: %v", plugin, err)
	}
}

func TestMigrationsConstrainPluginTables(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, databaseBefore(t, "999", "INSERT INTO accounts(subject,name) VALUES ('local','Studio')"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	plugins := []struct{ name, dir, before string }{
		{"taste", "../plugins/taste/migrations", "009"},
		{"chat", "../plugins/chat/migrations", "007"},
		{"library", "../library/migrations", "015"},
		{"dream", "../plugins/dream/migrations", "011"},
	}
	for _, p := range plugins {
		pluginsBefore(t, db, p.name, p.dir, p.before)
	}
	for _, statement := range []string{
		`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (1,1,'image','a.png',1,1,0,'image/png','','m',0)`,
		"INSERT INTO taste_dirty VALUES (1,99)",
		"INSERT INTO chat_conversations VALUES ('c',1,'t','m','idle','','',0,0,0)",
		`INSERT INTO chat_messages(conversation_id,turn,role,value) VALUES ('c','t','user','{"role":"user"}'),('c','t','developer','{}')`,
		`INSERT INTO chat_recreations VALUES (1,'a picture','{"model":"flux","prompt":"p"}')`,
		"INSERT INTO library_items VALUES (0,'loras','a','A','',json('{}'),0,1),(0,'instructions','b','B','',json('{}'),0,1)",
		"UPDATE library_item_versions SET saved_by=99",
		`INSERT INTO library_proposals VALUES ('p',1,'{}','pending',1,0)`,
		`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,provider,source,pass_reason,decided_by)
			VALUES (7,1,'compare','image','ready','p','r',0,'local','','mystery','you'),(8,1,'pair','video','decided','p','r',0,'cloud','comparison','taste','dream')`,
		"INSERT INTO dream_members(card_id,media_id) VALUES (7,1)",
		`INSERT INTO dream_proposals(account_id,body,status,kind,created_at) VALUES (1,'{}','pending','brief',0)`,
	} {
		if _, err := db.write.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	for _, p := range plugins {
		pluginsBefore(t, db, p.name, p.dir, "")
	}
	count := func(query string) (n int) {
		if err := db.read.QueryRowContext(ctx, query).Scan(&n); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
		return n
	}
	for query, want := range map[string]int{
		"SELECT count(*) FROM taste_dirty":                                                                                                        1,
		"SELECT count(*) FROM chat_messages WHERE role='assistant'":                                                                               1,
		"SELECT count(*) FROM chat_recreations WHERE model='flux' AND description='a picture'":                                                    1,
		"SELECT count(*) FROM library_items WHERE id IN ('a','b')":                                                                                1,
		"SELECT count(*) FROM library_item_versions WHERE saved_by IS NOT NULL":                                                                   0,
		"SELECT count(*) FROM library_proposals":                                                                                                  1,
		"SELECT count(*) FROM dream_cards WHERE id=7 AND format='single' AND provider='radiance' AND source='explore' AND pass_reason=''":         1,
		"SELECT count(*) FROM dream_cards WHERE id=8 AND format='pair' AND provider='cloud' AND decided_by='dream'":                               1,
		"SELECT count(*) FROM dream_members WHERE card_id=7":                                                                                      1,
		"SELECT count(*) FROM dream_proposals WHERE kind='brief'":                                                                                 1,
		"SELECT count(*) FROM sqlite_master WHERE name IN ('dream_cards_rating','dream_members_rating','dream_steers_media','taste_dirty_media')": 4,
	} {
		if got := count(query); got != want {
			t.Errorf("%s: %d, want %d", query, got, want)
		}
	}
	for _, statement := range []string{
		"INSERT INTO chat_messages(conversation_id,turn,role,value) VALUES ('c','t','robot','{}')",
		"INSERT INTO library_items VALUES (0,'bogus','a','A','',json('{}'),0,1)",
		"INSERT INTO dream_proposals(account_id,body,status) VALUES (1,'{}','weird')",
		"INSERT INTO taste_dirty VALUES (1,99)",
	} {
		if _, err := db.write.ExecContext(ctx, statement); err == nil {
			t.Errorf("accepted %s", statement)
		}
	}
}

func TestDreamPolicyMovesToDreamSettings(t *testing.T) {
	db, err := Open(t.Context(), databaseBefore(t, "069",
		"CREATE TABLE dream_policy (id INTEGER PRIMARY KEY, image_limit INTEGER NOT NULL, video_limit INTEGER NOT NULL, unseen_limit INTEGER, hard_ceiling INTEGER, override TEXT, image_idle_minutes INTEGER, image_switch_minutes INTEGER, video_idle_minutes INTEGER, version INTEGER NOT NULL DEFAULT 1)",
		"INSERT INTO dream_policy VALUES (1,0,3,NULL,0,'off',10,NULL,0,4)",
		`INSERT INTO studio_settings(key,value) VALUES ('plugins.dream.image-daily-limit','12')`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	stored, err := db.Settings(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for key, value := range stored {
		got[key] = string(value)
	}
	want := map[string]string{"plugins.dream.image-daily-limit": "0", "plugins.dream.video-daily-limit": "3", "plugins.dream.hard-ceiling": "false",
		"plugins.dream.override": `"off"`, "plugins.dream.image-idle-minutes": "10", "plugins.dream.video-idle-minutes": "0"}
	if !maps.Equal(got, want) {
		t.Fatalf("the stored policy should carry over as Dream's settings: %v", got)
	}
}
