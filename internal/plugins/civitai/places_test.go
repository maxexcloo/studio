package civitai

import (
	"context"
	"database/sql"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func said(list placeList) []string {
	out := make([]string, len(list.Items))
	for i, p := range list.Items {
		out[i] = p.Kind + " " + p.Key + " " + p.Name
	}
	slices.Sort(out)
	return out
}

func TestPlacesKeepCreatorsModelsAndSearches(t *testing.T) {
	t.Parallel()
	f := newSyncFixture(t)
	save := func(kind, key, name string) error {
		_, err := f.s.savePlace(t.Context(), f.account, placeForm{placeKey{kind, key}, name})
		return err
	}
	for _, p := range [][3]string{{"creator", "wren", ""}, {"creator", "Wren", ""}, {"model", "7", "Ink"}, {"search", "tag=style&q=moss garden", "Moss"},
		{"search", "q=moss+garden&tag=style", "Gardens"}} {
		if err := save(p[0], p[1], p[2]); err != nil {
			t.Fatalf("%v: %v", p, err)
		}
	}
	for _, p := range [][3]string{{"creator", "not a name", ""}, {"model", "x", "Ink"}, {"search", "q=moss", " "}, {"search", "username=wren", "Wren"},
		{"search", "q=moss&sort=Newest", "Newest"}, {"post", "7", "Post"}} {
		if save(p[0], p[1], p[2]) == nil {
			t.Errorf("%v was saved", p)
		}
	}
	// A model goes by the name Civitai gives it now.
	if err := f.s.renamePlaces(t.Context(), f.account, []model{{ID: 7, Name: "Ink Wash"}}); err != nil {
		t.Fatal(err)
	}
	list, err := f.s.removePlace(t.Context(), f.account, placeKey{"creator", "nobody"})
	if err != nil {
		t.Fatal(err)
	}
	if got := said(list); !slices.Equal(got, []string{"creator wren Wren", "model 7 Ink Wash", "search q=moss+garden&tag=style Gardens"}) {
		t.Fatalf("places = %q", got)
	}
}

func TestFollowsAndPagesBecomePlaces(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	sub, _ := fs.Sub(contents, "migrations")
	if err := db.MigratePlugin(ctx, "civitai", testsqlite.MigrationsBefore(t, sub, "149")); err != nil {
		t.Fatal(err)
	}
	a, err := db.Account(ctx, "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	pages := [][2]string{
		{"Wren's Models", "/models?username=Wren&sort=Newest&period=AllTime"},
		{"painter's Images", "/images?username=painter&sort=Newest&period=AllTime"},
		{"painter's Videos", "/videos?username=painter"},
		{"Images · Ink Wash · Newest", "/images?modelId=7&sort=Newest&period=AllTime"},
		{"Videos · Ink Wash", "/videos?modelId=7&sort=Most+Reactions&period=AllTime"},
		{`Models · "moss" · Newest`, "/models?query=moss+garden&sort=Newest&period=AllTime"},
		{"Mossy Pictures", "/images?prompt=moss%20garden&sort=Newest&period=AllTime"},
		{"Gum LoRAs", "/models?types=lora&query=gum&baseModels=B&baseModels=A&sort=Newest"},
		{"Style", "/images?tag=style&tagId=77&sort=Newest"},
		{"Quoted", `/models?query="a*b"`},
		{"Everything New", "/models?sort=Newest&period=AllTime"},
		{"Models", "/models"},
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO civitai_follows VALUES (?,'wren',1)", a.ID); err != nil {
			return err
		}
		for i, p := range pages {
			if _, err := tx.ExecContext(ctx, "INSERT INTO civitai_pages VALUES (?,?,?,?,?)", a.ID, string(rune('a'+i)), p[0], p[1], i); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MigratePlugin(ctx, "civitai", sub); err != nil {
		t.Fatal(err)
	}
	s := &service{Services: plugin.Services{Store: db}}
	list, err := s.listPlaces(context.Background(), store.Account{ID: a.ID}, plugin.None{})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"creator painter painter", "creator wren wren", "model 7 Ink Wash",
		"search baseModels=B&baseModels=A&q=gum&types=lora Gum LoRAs", `search q="a%2Ab" Quoted`,
		`search q=moss+garden "moss" · Newest`, "search tag=style&tagId=77 Style"}
	if got := said(list); !slices.Equal(got, want) {
		t.Fatalf("places:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
