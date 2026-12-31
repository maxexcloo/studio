package learn

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Liked work from long ago starts new work as readily as the newest.
func TestLikedBasesDrawFromTheWholeHistory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 400 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',0,'star')`, a.ID, fmt.Sprint("a lantern in fog ", i)); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var oldest int64
	err := db.Read(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT min(id)+200 FROM media WHERE account_id=?", a.ID).Scan(&oldest); err != nil {
			return err
		}
		bases, err := LikedBases(ctx, tx, a.ID, "image", "comparison", 20, true)
		if err != nil {
			return err
		}
		if !slices.ContainsFunc(bases, func(b Base) bool { return b.ID < oldest }) {
			t.Fatalf("no base came from the older half of 400 likes: %+v", bases)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestLikedBasesExcludeAnimatedAndPreferFreshContext(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	var animatedID, derivedID, plainID, chatContextID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		insert := func(prompt, origin, originRef, notes string) (int64, error) {
			var id int64
			err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,verdict,origin,origin_ref,notes)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',0,'star',?,?,?) RETURNING id`, a.ID, prompt, origin, originRef, notes).Scan(&id)
			return id, err
		}
		var err error
		if animatedID, err = insert("already animated lantern", "composer", "", ""); err != nil {
			return err
		}
		if derivedID, err = insert("already recreated lantern", "composer", "", ""); err != nil {
			return err
		}
		if plainID, err = insert("plain fresh lantern", "composer", "", ""); err != nil {
			return err
		}
		if chatContextID, err = insert("chat context lantern", "chat", "conv-1", ""); err != nil {
			return err
		}
		// Give animatedID a non-deleted derived video outside Dream.
		if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,parent_id,created_at,action)
			VALUES (?,'video','v',1,1,5,'video/mp4','vid','h3',?,0,'animate')`, a.ID, animatedID); err != nil {
			return err
		}
		// Give derivedID a non-deleted derived image edit.
		if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,parent_id,created_at,action)
			VALUES (?,'image','e',1,1,0,'image/png','edit','m',?,0,'edit')`, a.ID, derivedID); err != nil {
			return err
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		bases, err := LikedBases(ctx, tx, a.ID, "image", "animate", 10, true)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(bases, func(b Base) bool { return b.ID == animatedID }) {
			t.Fatalf("animate must exclude images that already have a derived video: %+v", bases)
		}
		// The chat's and the plain like take turns to lead; the unrated edit follows them and the used like comes last.
		if len(bases) != 4 || !slices.Contains([]int64{chatContextID, plainID}, bases[0].ID) || !slices.Contains([]int64{chatContextID, plainID}, bases[1].ID) ||
			bases[0].ID == bases[1].ID || bases[2].Standing != "made" || bases[3].ID != derivedID {
			t.Fatalf("expected order [chatContext=%d and plain=%d, edit, derived=%d], got %+v", chatContextID, plainID, derivedID, bases)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// An image a clip's job refers to was animated, whatever the query asking calls it.
func TestAReferencedImageWasAnimated(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		picture, clip, fresh := dreamtest.MediaRow(t, tx, a.ID, nil), dreamtest.MediaRow(t, tx, a.ID, nil), dreamtest.MediaRow(t, tx, a.ID, nil)
		var job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'video','h3','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET kind='video',job_id=? WHERE id=?", job, clip); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO job_references(job_id,position,media_id,role) VALUES (?,0,?,'start')", job, picture); err != nil {
			return err
		}
		for _, alias := range []string{"m", "x"} {
			rows, err := tx.QueryContext(ctx, "SELECT "+alias+".id FROM media "+alias+" WHERE "+alias+".account_id=?1 AND "+alias+".kind='image' AND "+Unanimated(alias+".id"), a.ID)
			if err != nil {
				return err
			}
			got, err := database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
			if err != nil {
				return err
			}
			if !slices.Equal(got, []int64{fresh}) {
				t.Errorf("as %s, the images never animated are %v, want %d alone", alias, got, fresh)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
