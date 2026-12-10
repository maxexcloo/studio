package compare

import (
	"database/sql"
	"io/fs"
	"path/filepath"
	"testing"
	"testing/fstest"

	"github.com/maxexcloo/studio/internal/store"
)

func TestRatingsMoveToVariantMedia(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, _ := fs.Sub(migrations, "migrations")
	names, _ := fs.Glob(files, "*.sql")
	before := fstest.MapFS{}
	for _, name := range names {
		if name >= "009" {
			continue
		}
		body, _ := fs.ReadFile(files, name)
		before[name] = &fstest.MapFile{Data: body}
	}
	if err := db.MigratePlugin(ctx, "compare", before); err != nil {
		t.Fatal(err)
	}
	a, err := db.SignIn(ctx, "owner", "Owner", true)
	if err != nil {
		t.Fatal(err)
	}
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for id := 1; id <= 8; id++ {
			verdict := "neutral"
			if id == 3 {
				verdict = "dislike"
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,params,set_id,created_at,verdict)
				VALUES (?,?,'image','p',1,1,0,'image/png','','m','{}','',0,?)`, id, a.ID, verdict); err != nil {
				return err
			}
		}
		// 1: liked with media 1 and 2 (winner 2); 2: disliked, media 3 (already disliked) and 4;
		// 3: liked without a winner, media 5 and 6; 4: neutral, media 7. Media 8 is in none.
		_, err := tx.ExecContext(ctx, `INSERT INTO comparisons(id,account_id,title,prompt,created_at,rating,winner_id) VALUES
			(1,?1,'a','',0,'like',2),(2,?1,'b','',0,'dislike',NULL),(3,?1,'c','',0,'like',NULL),(4,?1,'d','',0,'neutral',NULL);
			INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request,media_id) VALUES
			(1,0,'A','image','m','{}',1),(1,1,'B','image','m','{}',2),(2,0,'A','image','m','{}',3),(2,1,'B','image','m','{}',4),
			(3,0,'A','image','m','{}',5),(3,1,'B','image','m','{}',6),(4,0,'A','image','m','{}',7)`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "compare", files); err != nil {
		t.Fatal(err)
	}
	want := map[int]string{1: "neutral", 2: "like", 3: "dislike", 4: "dislike", 5: "like", 6: "like", 7: "neutral", 8: "neutral"}
	var history int
	err = db.Read(ctx, func(tx *sql.Tx) error {
		for id, verdict := range want {
			var got string
			if err := tx.QueryRowContext(ctx, "SELECT verdict FROM media WHERE id=?", id).Scan(&got); err != nil {
				return err
			}
			if got != verdict {
				t.Errorf("media %d is %s, want %s", id, got, verdict)
			}
		}
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM media_verdicts").Scan(&history)
	})
	if err != nil {
		t.Fatal(err)
	}
	if history != 4 {
		t.Fatalf("%d verdicts recorded for undo, want 4 (media 2, 4, 5 and 6)", history)
	}
}
