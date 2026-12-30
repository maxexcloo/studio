package store

import (
	"database/sql"
	"path/filepath"
	"slices"
	"testing"
)

func TestUnembeddedFollowsVectors(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	items := make([]Media, 3)
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for i := range items {
			items[i] = Media{AccountID: a.ID, Kind: "image", Path: string(rune('a' + i)), MIME: "image/png"}
			if err := insertMedia(ctx, tx, &items[i]); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	unembedded := func() []int64 {
		t.Helper()
		list, err := db.Unembedded(ctx, 10)
		if err != nil {
			t.Fatal(err)
		}
		var ids []int64
		for _, m := range list {
			ids = append(ids, m.ID)
		}
		return ids
	}
	if err := db.SaveVector(ctx, items[1], "fixture", []float32{1}); err != nil {
		t.Fatal(err)
	}
	if got := unembedded(); !slices.Equal(got, []int64{items[2].ID, items[0].ID}) {
		t.Fatalf("unembedded after one vector: %v", got)
	}
	if err := db.KeepVectors(ctx, "another"); err != nil {
		t.Fatal(err)
	}
	if got := unembedded(); len(got) != 3 {
		t.Fatalf("an item whose vector was dropped was not embedded again: %v", got)
	}
	if err := db.SaveVector(ctx, items[1], "another", []float32{1}); err != nil {
		t.Fatal(err)
	}
	if err := db.RetryLater(ctx, items[0].ID, "embed"); err != nil {
		t.Fatal(err)
	}
	// An item a model failed on waits its turn, until another model takes over.
	for _, next := range []struct {
		model string
		want  int
	}{{"another", 1}, {"third", 3}} {
		if err := db.KeepVectors(ctx, next.model); err != nil {
			t.Fatal(err)
		}
		if got := unembedded(); len(got) != next.want {
			t.Fatalf("with model %s, to embed: %v, want %d", next.model, got, next.want)
		}
	}
}

func TestAVersionKeepsItsGroupsTitle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	insert := func(m Media) Media {
		t.Helper()
		m.AccountID, m.Kind, m.MIME = a.ID, "image", "image/png"
		if err := db.Write(ctx, func(tx *sql.Tx) error { return insertMedia(ctx, tx, &m) }); err != nil {
			t.Fatal(err)
		}
		return m
	}
	original := insert(Media{Path: "a"})
	if _, err := db.Describe(ctx, original.ID, "1", Description{Title: "Tea Mug on Rainy Windowsill", Tags: []string{}}); err != nil {
		t.Fatal(err)
	}
	version := insert(Media{Path: "b", ParentID: &original.ID})
	if version.Title != "Tea Mug on Rainy Windowsill" {
		t.Fatalf("a new version's title: %q", version.Title)
	}
	// The describer keeps the group's title rather than writing its own.
	described, err := db.Describe(ctx, version.ID, "1", Description{Title: "Ceramic Mug of Tea", Tags: []string{}})
	if err != nil {
		t.Fatal(err)
	}
	if described.Title != "Tea Mug on Rainy Windowsill" {
		t.Fatalf("a described version's title: %q", described.Title)
	}
	if named := insert(Media{Path: "c", ParentID: &original.ID, Title: "Night"}); named.Title != "Night" {
		t.Fatalf("a named version's title: %q", named.Title)
	}
}

// Captions written before versions were numbered stay current, so a reworded instruction doesn't
// send the whole gallery back to the vision model.
func TestCaptionsWrittenBeforeVersionsStayCurrent(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := Open(ctx, databaseBefore(t, "134", `INSERT INTO accounts(id,subject,name) VALUES (1,'local','Studio')`,
		`INSERT INTO studio_settings(key,value) VALUES ('models.vision','"eyes"')`,
		`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,described) VALUES
			(1,'image','a.png',1,1,0,'image/png','','',0,'0123456789ab'),(1,'image','b.png',1,1,0,'image/png','','',0,'')`))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for version, want := range map[string]int{"eyes/1": 1, "eyes/2": 2} {
		if status, err := db.DescriptionStatus(ctx, version); err != nil || status.Captions != want || status.Vectors != 2 {
			t.Errorf("left for %s: %+v, %v; want %d captions", version, status, err, want)
		}
	}
}
