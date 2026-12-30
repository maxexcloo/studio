package listing_test

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestGallerySearchForgivesTypos(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	account, err := s.Accounts.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	err = s.Write(ctx, func(tx *sql.Tx) error {
		for i, prompt := range []string{"a portrait at dusk", "the lighthouse keeper", "a night market", "a light rain", "black & white", "a 🦊 in snow"} {
			if _, err := tx.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin)
				VALUES (?,'image',?,1024,1024,0,'image/png',?,'model',?,'composer')`, account.ID, fmt.Sprint("m/", i), prompt, i+1); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for search, want := range map[string]int{
		"portrait": 1, "potrait": 1, "Protrait dusk": 1, "portr": 1,
		"lighthuose keeper": 1, "lighthose": 1,
		// A word the index holds, or starts, matches only itself.
		"light": 2, "night": 1, "nigth": 1,
		// A symbol the index leaves out is passed over beside words, but not an emoji it holds.
		"black & white": 1, "Balck — white": 1, "white , \" black": 1, "&": 0,
		"🦊": 1, "🦊 snow": 1, "🦊 white": 0, "🐈 white": 1,
		// A short word allows no typo.
		"dsuk": 0,
	} {
		if got, err := s.Listing.CountGallery(ctx, account.ID, listing.GalleryFilter{Search: search}); err != nil || got != want {
			t.Errorf("%q found %d (%v), want %d", search, got, err, want)
		}
	}
}
