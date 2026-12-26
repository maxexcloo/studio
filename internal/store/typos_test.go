package store

import (
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
)

func TestGallerySearchForgivesTypos(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, err := openTest(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	account, err := s.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	err = s.Write(ctx, func(tx *sql.Tx) error {
		for i, prompt := range []string{"a portrait at dusk", "the lighthouse keeper", "a night market", "a light rain"} {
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
		// A short word allows no typo.
		"dsuk": 0,
	} {
		if got, err := s.CountGallery(ctx, account.ID, GalleryFilter{Search: search}); err != nil || got != want {
			t.Errorf("%q found %d (%v), want %d", search, got, err, want)
		}
	}
}
