package library

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestTheListingIsKeptUntilFilesChange(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"files":[{"directory":"loras","name":"%d.safetensors"}]}`, asked.Add(1))
	}))
	defer upstream.Close()
	l := library{Service: core.New(plugin.Services{Agent: agent.NewClient(upstream.URL, "")}), installed: &keptListing{}}
	read := func(want string) {
		t.Helper()
		listing, err := l.installedFiles(t.Context())
		if err != nil || len(listing.Files) != 1 || listing.Files[0].Name != want {
			t.Fatalf("got %+v %v, want %s", listing.Files, err, want)
		}
	}
	read("1.safetensors")
	read("1.safetensors")
	l.Agent.FilesChanged()
	read("2.safetensors")
	read("2.safetensors")
	l.installed.until = time.Now()
	read("3.safetensors")
}

// Library records the LoRAs put beside Radiance by hand as it starts, which may land while the list is read.
func TestALoraRecordedWhileTheListIsReadStaysInIt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testsqlite.OpenStore(t)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := records.Save(ctx, tx, records.Entry{Kind: "loras", ID: "ink", Name: "Ink", Data: json.RawMessage("{}")}, 0)
			return err
		}); err != nil {
			t.Error(err)
		}
		io.WriteString(w, `{"files":[{"directory":"loras","name":"ink.safetensors","metadata":{"studio":{"source":"https://civitai.com/models/42"}}}]}`)
	}))
	defer upstream.Close()
	l := library{Service: core.New(plugin.Services{Agent: agent.NewClient(upstream.URL, ""), Enabled: func(string) bool { return false }, Radiance: radiance.New(upstream.URL, ""), Store: db}),
		installed: &keptListing{}}
	page, err := l.list(ctx, accounts.Account{ID: 1, Access: accounts.Access{Features: map[string]bool{"loras": true}}}, listQuery{recordQuery: recordQuery{collection: collection{Kind: "loras"}}})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != "ink" || page.Items[0].Source == nil {
		t.Fatalf("got %+v %v, want ink with its source", page.Items, err)
	}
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
	db.Models.NamesChanged()
	check("shrub", "heath")
	family = "wattle"
	rad.InvalidateModels()
	check("tree", "wattle")
}
