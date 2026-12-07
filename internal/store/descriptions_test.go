package store

import (
	"database/sql"
	"path/filepath"
	"slices"
	"testing"
)

func TestUnembeddedFollowsVectors(t *testing.T) {
	ctx := t.Context()
	db, err := Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	items := make([]Media, 3)
	err = db.Write(ctx, func(tx *sql.Tx) error {
		for i := range items {
			items[i] = Media{AccountID: a.ID, Kind: "image", Path: string(rune('a' + i)), MIME: "image/png", Params: []byte("{}")}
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
}
