package library

import (
	"path/filepath"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestDownloadsTakeTheirRecordsNames(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := records.Import(ctx, db, []records.Entry{{Kind: "loras", ID: "ink_v2", Name: "Ink Wash", Data: []byte(`{}`)}}); err != nil {
		t.Fatal(err)
	}
	l := library{Service: core.New(plugin.Services{Store: db}), titles: &sync.Map{}}
	l.titles.Store("b", "Paper Cut")
	got := l.titled(ctx, []agent.Download{
		{ID: "a", Directory: "loras", Name: "ink_v2.safetensors"},
		{ID: "b", Directory: "loras", Name: "paper_cut.safetensors"},
		{ID: "c", Directory: "models", Name: "unknown.safetensors"},
	})
	for i, want := range []string{"Ink Wash", "Paper Cut", ""} {
		if got[i].Title != want {
			t.Errorf("download %d is titled %q, want %q", i, got[i].Title, want)
		}
	}
}
