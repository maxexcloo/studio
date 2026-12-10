package store

import (
	"database/sql"
	"testing"
)

// The migration turns each text set ID into a set row: a prefix becomes its origin and the rest
// its name, a title moves onto it, and items and jobs point at it.
func TestMigrationMakesSetsFromTextIDs(t *testing.T) {
	ctx := t.Context()
	file := databaseBefore(t, "058",
		"INSERT INTO accounts(subject,name) VALUES ('local','Studio')",
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,set_id,origin,origin_ref,hidden,created_at) VALUES
			(1,'image','a.png',1,1,0,'image/png','gum','m','chat:c1:t1','chat','c1',0,10),
			(1,'image','b.png',1,1,0,'image/png','wattle','m','chat:c1:t1','chat','c1',0,20),
			(1,'image','c.png',1,1,0,'image/png','reef','m','dream:5','dream','5',1,30),
			(1,'image','d.png',1,1,0,'image/png','surf','m','3','composer','',0,40),
			(1,'image','e.png',1,1,0,'image/png','post','m','reddit:abc','reddit','https://example.com/abc',0,50),
			(1,'image','f.png',1,1,0,'image/png','loose','m','','upload','',0,60)`,
		"INSERT INTO set_titles VALUES (1,'3','Beach Walk')",
		`INSERT INTO jobs(account_id,kind,provider,model,request,status,created_at,updated_at,result_set,staged_set,group_id,origin) VALUES
			(1,'image','radiance','m','{}','done',5,5,'chat:c1:t1','',NULL,'chat'),
			(1,'image','radiance','m','{}','done',6,6,'','dream:5',NULL,'dream'),
			(1,'image','radiance','m','{}','done',7,7,'','',NULL,'composer'),
			(1,'image','radiance','m','{}','queued',8,8,'','',NULL,'composer')`)
	db, err := Open(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	type set struct {
		origin, ref, title string
		staged             bool
		members            int
		cover, first       int64
	}
	sets := map[string]set{}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT group_concat(m.path), s.origin, s.origin_ref, s.title, s.staged, s.members, coalesce(s.cover_id, 0), coalesce(s.first_id, 0)
			FROM sets s LEFT JOIN media m ON m.set_id = s.id GROUP BY s.id`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var paths sql.NullString
			var s set
			if err := rows.Scan(&paths, &s.origin, &s.ref, &s.title, &s.staged, &s.members, &s.cover, &s.first); err != nil {
				return err
			}
			sets[paths.String] = s
		}
		return rows.Err()
	}); err != nil {
		t.Fatal(err)
	}
	want := map[string]set{
		"a.png,b.png": {origin: "chat", ref: "c1:t1", members: 2, cover: 2, first: 1},
		"c.png":       {origin: "dream", ref: "5", staged: true},
		"d.png":       {origin: "composer", title: "Beach Walk", members: 1, cover: 4, first: 4},
		"e.png":       {origin: "reddit", ref: "abc", members: 1, cover: 5, first: 5},
	}
	if len(sets) != len(want) {
		t.Fatalf("sets = %+v", sets)
	}
	for paths, s := range want {
		if sets[paths] != s {
			t.Errorf("set of %q = %+v, want %+v", paths, sets[paths], s)
		}
	}
	var jobs string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT group_concat(j.id || '=' || coalesce((SELECT group_concat(path) FROM media WHERE set_id = j.set_id), j.set_id), ' ')
			FROM jobs j`).Scan(&jobs)
	}); err != nil || jobs != "1=a.png,b.png 2=c.png 3=d.png" {
		t.Fatalf("jobs' sets = %q, %v", jobs, err)
	}
}
