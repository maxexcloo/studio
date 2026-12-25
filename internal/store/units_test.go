package store

import "testing"

func TestMigrationsUseEpochDaysAndMilliseconds(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, databaseBefore(t, "999", "INSERT INTO accounts(subject,name) VALUES ('local','Studio')"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	plugins := []struct{ name, dir, before string }{
		{"taste", "../plugins/taste/migrations", "010"},
		{"chat", "../plugins/chat/migrations", "008"},
		{"cloud", "../plugins/cloud/migrations", "004"},
		{"mcp", "../plugins/mcp/migrations", "004"},
		{"dream", "../plugins/dream/migrations", "012"},
	}
	for _, p := range plugins {
		pluginsBefore(t, db, p.name, p.dir, p.before)
	}
	for _, statement := range []string{
		"INSERT INTO cloud_usage VALUES (1,'2026-12-10',3)",
		"INSERT INTO dream_quota_resets VALUES (1,'1970-01-03','image',9)",
		"INSERT INTO mcp_upload_claims VALUES ('n',1700000000)",
		"INSERT INTO taste_work(account_id,key,text,path) VALUES (1,'k','t','')",
		"INSERT INTO chat_conversations VALUES ('c',1,'t','m','idle','','',0,0,0)",
		`INSERT INTO chat_messages(conversation_id,turn,role,value) VALUES ('c','t','user','{"role":"user","content":"hi"}')`,
		`INSERT INTO dream_cards(id,account_id,format,kind,status,prompt,reason,created_at,source) VALUES (1,1,'single','image','ready','p','r',0,'explore')`,
		"INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at) VALUES (1,1,'image','m','{}','done',0,0)",
		"INSERT INTO dream_jobs(card_id,job_id,request) VALUES (1,1,'{}')",
	} {
		if _, err := db.write.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	for _, p := range plugins {
		pluginsBefore(t, db, p.name, p.dir, "")
	}
	for query, want := range map[string]int64{
		"SELECT count(*) FROM sqlite_master WHERE name='cloud_usage'":                        0,
		"SELECT day FROM dream_quota_resets":                                                 2,
		"SELECT expires_at FROM mcp_upload_claims":                                           1700000000000,
		"SELECT count(*) FROM chat_messages WHERE value->>'$.role' IS NULL AND content='hi'": 1,
		"SELECT count(*) FROM pragma_table_info('taste_work') WHERE name='path'":             0,
		"SELECT count(*) FROM pragma_table_info('dream_jobs') WHERE name='request'":          0,
	} {
		var got int64
		if err := db.read.QueryRowContext(ctx, query).Scan(&got); err != nil || got != want {
			t.Errorf("%s: %d %v, want %d", query, got, err, want)
		}
	}
}
