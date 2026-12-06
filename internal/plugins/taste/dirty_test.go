package taste

import (
	"io/fs"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
)

func TestLegacyUpsertsMarkTasteWorkOnce(t *testing.T) {
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	migrations, _ := fs.Sub(schema, "migrations")
	if err := db.MigratePlugin(ctx, "taste", migrations); err != nil {
		t.Fatal(err)
	}
	account, err := db.Account(ctx, "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	for _, title := range []string{"Gum Trees", "Gum Trees at Dusk"} {
		item := store.Media{AccountID: account.ID, Kind: "image", Path: "a.png", MIME: "image/png", Title: title, Verdict: "neutral",
			Caption: "Gum trees.", Tags: []string{"tree", "tree"}, Params: []byte("{}")}
		if _, err := db.ImportMedia(ctx, store.LegacyRef{Key: "a", Hash: title}, &item); err != nil {
			t.Fatalf("legacy import of %q: %v", title, err)
		}
	}
}
