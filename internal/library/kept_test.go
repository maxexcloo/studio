package library

import (
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestTheListingIsKeptUntilFilesChange(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"files":[{"directory":"loras","name":"%d.safetensors"}]}`, asked.Add(1))
	}))
	defer upstream.Close()
	l := library{Services: plugin.Services{Agent: agent.NewClient(upstream.URL, "")}, installed: &keptListing{}}
	read := func(want string) {
		t.Helper()
		listing, err := l.installedFiles(t.Context())
		if err != nil || len(listing.Files) != 1 || listing.Files[0].Name != want {
			t.Fatalf("got %+v %v, want %s", listing.Files, err, want)
		}
	}
	read("1.safetensors")
	read("1.safetensors")
	l.filesChanged()
	read("2.safetensors")
	read("2.safetensors")
	l.installed.until = time.Now()
	read("3.safetensors")
}

func TestFamiliesAreBuiltAgainOnceSomethingChanged(t *testing.T) {
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	family := "gum"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"data":[{"id":"tree","metadata":{"family_name":%q}}]}`, family)
	}))
	defer upstream.Close()
	rad := radiance.New(upstream.URL, "")
	rad.ModelsTTL = time.Minute
	check := func(model, want string) {
		t.Helper()
		if got := LoadModelFamilies(ctx, rad, db).Family(model); got != want {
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
	db.NamesChanged()
	check("shrub", "heath")
	family = "wattle"
	rad.InvalidateModels()
	check("tree", "wattle")
}
