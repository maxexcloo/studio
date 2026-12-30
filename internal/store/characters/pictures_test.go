package characters_test

import (
	"database/sql"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A character's name is the account's once and its pictures the account's own images, one of which reads
// as none once it is deleted.
func TestPicturesAreTheAccountsOwnImages(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner := testsqlite.OpenOwned(t)
	other, err := db.Accounts.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	add := func(account int64, kind string) int64 {
		t.Helper()
		m := items.Media{AccountID: account, Kind: kind, Path: "a", MIME: kind + "/x"}
		if err := db.Write(ctx, func(tx *sql.Tx) error { return items.Insert(ctx, tx, &m) }); err != nil {
			t.Fatal(err)
		}
		return m.ID
	}
	face, body := add(owner, "image"), add(owner, "image")
	mara, err := db.Characters.SaveCharacter(ctx, owner, characters.Character{Name: "Mara", Face: face, Body: body})
	if err != nil || mara.Face != face || mara.Body != body {
		t.Fatalf("saved %+v: %v", mara, err)
	}
	for name, c := range map[string]struct {
		character characters.Character
		want      error
	}{
		"a name in use":     {characters.Character{Name: "mara"}, characters.ErrCharacterName},
		"a video":           {characters.Character{Name: "Tom", Face: add(owner, "video")}, characters.ErrCharacterPicture},
		"another's picture": {characters.Character{Name: "Tom", Scene: add(other.ID, "image")}, characters.ErrCharacterPicture},
	} {
		if _, err := db.Characters.SaveCharacter(ctx, owner, c.character); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	if _, err := db.Characters.SaveCharacter(ctx, other.ID, characters.Character{Name: "Mara"}); err != nil {
		t.Errorf("another account's Mara: %v", err)
	}
	if _, err := db.Items.RetireMedia(ctx, owner, face); err != nil {
		t.Fatal(err)
	}
	if all, err := db.Characters.All(ctx, owner); err != nil || len(all) != 1 || all[0].Face != 0 || all[0].Body != body {
		t.Errorf("without the face: %+v, %v", all, err)
	}
}
