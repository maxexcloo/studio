package listing

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
)

// A search holds only what it finds, whatever the IDs.
func TestFoundIsSparse(t *testing.T) {
	t.Parallel()
	db, err := database.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"), "sqlite", os.DirFS("../migrations"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	known := models.New(db)
	account, err := accounts.New(db, known).Account(t.Context(), "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	s := New(db, items.New(db), known)
	const far = int64(1) << 40
	for id, prompt := range map[int64]string{3: "red dress", far: "a red dress", far + 5: "a dress, red", far + 9: "blue coat"} {
		if _, err := db.WriteDB.Exec(`INSERT INTO media(id,account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
			VALUES (?,?,'image',?,1,1,0,'image/png',?,'',1)`, id, account.ID, fmt.Sprint(id), prompt); err != nil {
			t.Fatal(err)
		}
	}
	filter := GalleryFilter{Search: "red dress"}
	if err := s.find(t.Context(), account.ID, &filter); err != nil {
		t.Fatal(err)
	}
	f := filter.found
	if !slices.Equal(f.ids, []int64{3, far, far + 5}) || !slices.Equal(f.tiers, []uint8{tierPhrase, tierPhrase, tierWhole}) {
		t.Fatalf("found %v in tiers %v", f.ids, f.tiers)
	}
	if f.tier(far+9) != 0 || f.tier(-1) != 0 || (*found)(nil).tier(3) != 0 {
		t.Error("an item not found has a tier")
	}
	if got := f.within(tierWhole, math.MaxUint8); got != fmt.Sprintf("[%d]", far+5) {
		t.Errorf("found whole: %s", got)
	}
}
