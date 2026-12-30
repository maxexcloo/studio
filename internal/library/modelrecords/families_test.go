package modelrecords

import (
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestFamiliesAreBuiltAgainOnceSomethingChanged(t *testing.T) {
	ctx := t.Context()
	db := librarytest.Store(t)
	family := "gum"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"data":[{"id":"tree","metadata":{"family_name":%q}}]}`, family)
	}))
	defer upstream.Close()
	rad := radiance.New(upstream.URL, "")
	rad.ModelsTTL = time.Minute
	check := func(model, want string) {
		t.Helper()
		if got := LoadFamilies(ctx, rad, db).Family(model); got != want {
			t.Fatalf("%s is of %q, want %q", model, got, want)
		}
	}
	check("tree", "gum")
	first := families.built.byModel
	check("tree", "gum")
	if fmt.Sprintf("%p", first) != fmt.Sprintf("%p", families.built.byModel) {
		t.Error("nothing changed, yet the families were built again")
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'models','shrub','Shrub','','{"family":"heath"}',0,1)`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	db.Models.NamesChanged()
	check("shrub", "heath")
	family = "wattle"
	rad.InvalidateModels()
	check("tree", "wattle")
}
