package store

import (
	"database/sql"
	"io/fs"
	"path"
	"path/filepath"
	"testing"
)

func TestStarHideMigrationMapsRatings(t *testing.T) {
	ctx := t.Context()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "old.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	files, _ := fs.Glob(migrations, "migrations/*.sql")
	run := func(file string) {
		body, err := fs.ReadFile(migrations, file)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, string(body)); err != nil {
			t.Fatalf("%s: %v", path.Base(file), err)
		}
	}
	last := len(files) - 1
	if path.Base(files[last]) != "058_star_hide.sql" {
		t.Fatalf("the Star and Hide migration is no longer the latest: %s", files[last])
	}
	for _, file := range files[:last] {
		run(file)
	}
	for _, statement := range []string{
		`CREATE TABLE taste_dirty(account_id INTEGER, media_id INTEGER)`,
		`CREATE TRIGGER taste_dirty_media_update AFTER UPDATE OF prompt,verdict ON media BEGIN INSERT INTO taste_dirty VALUES (new.account_id, new.id); END`,
		`INSERT INTO accounts(id,subject,name) VALUES (1,'a','A')`,
		`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,settings,set_id,created_at,verdict,favourite) VALUES
			(1,1,'image','1',1,1,0,'image/png','','m','{}','',0,'like',0), (2,1,'image','2',1,1,0,'image/png','','m','{}','',0,'dislike',1),
			(3,1,'image','3',1,1,0,'image/png','','m','{}','',0,'neutral',1), (4,1,'image','4',1,1,0,'image/png','','m','{}','',0,'neutral',0)`,
		`INSERT INTO media_verdicts(media_id,previous,created_at) VALUES (1,'dislike',0),(2,'like',0),(3,'neutral',0)`,
		`INSERT INTO gallery_views(account_id,id,name,filters) VALUES (1,'a','A','{"verdict":"like","excludeDisliked":true}'),
			(1,'b','B','{"favourite":true,"kind":"image"}'), (1,'c','C','{"verdict":"dislike"}')`,
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	run(files[last])
	for query, want := range map[string]string{
		"SELECT group_concat(verdict) FROM (SELECT verdict FROM media ORDER BY id)":              "star,hide,star,neutral",
		"SELECT group_concat(previous) FROM (SELECT previous FROM media_verdicts ORDER BY id)":   "hide,star,neutral",
		"SELECT group_concat(filters, ' ') FROM (SELECT filters FROM gallery_views ORDER BY id)": `{"verdict":"star"} {"kind":"image","verdict":"star"} {"verdict":"hide"}`,
	} {
		var got string
		if err := db.QueryRowContext(ctx, query).Scan(&got); err != nil || got != want {
			t.Errorf("%s: got %q (%v), want %q", query, got, err, want)
		}
	}
}
