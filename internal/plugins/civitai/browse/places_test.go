package browse

import (
	"context"
	"database/sql"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/civitaitest"
	"github.com/maxexcloo/studio/internal/plugins/civitai/migrations"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/store/accounts"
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
	f := civitaitest.New(t)
	s := New(f.Services, site.New(f.Services, f.Client, ""))
	save := func(kind, key, name string) error {
		_, err := s.SavePlace(t.Context(), f.Account, PlaceForm{PlaceKey{kind, key}, name})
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
	if err := s.renamePlaces(t.Context(), f.Account, []Model{{ID: 7, Name: "Ink Wash"}}); err != nil {
		t.Fatal(err)
	}
	list, err := s.RemovePlace(t.Context(), f.Account, PlaceKey{"creator", "nobody"})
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
	if err := db.MigratePlugin(ctx, "civitai", testsqlite.MigrationsBefore(t, migrations.Files, "149")); err != nil {
		t.Fatal(err)
	}
	a, err := db.Accounts.Account(ctx, "person", "Person")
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
	if err := db.MigratePlugin(ctx, "civitai", migrations.Files); err != nil {
		t.Fatal(err)
	}
	s := New(plugin.Services{Store: db}, nil)
	list, err := s.ListPlaces(context.Background(), accounts.Account{ID: a.ID}, plugin.None{})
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
