package files

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func TestDownloadsTakeTheirRecordsNames(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := librarytest.Store(t)
	if err := records.Import(ctx, db, []records.Entry{{Kind: "loras", ID: "ink_v2", Name: "Ink Wash", Data: []byte(`{}`)}}); err != nil {
		t.Fatal(err)
	}
	s := New(core.New(plugin.Services{Store: db}), nil, nil, nil)
	s.titles.Store("b", "Paper Cut")
	got := s.titled(ctx, []agent.Download{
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

// Downloads whose records a fault hides go by their sources' names, and Studio's log says why.
func TestDownloadsNamesAFaultHidesAreLogged(t *testing.T) {
	ctx := t.Context()
	db := librarytest.Store(t)
	if err := records.Import(ctx, db, []records.Entry{{Kind: "loras", ID: "ink", Name: "Ink", Data: []byte(`{}`)}, {Kind: "loras", ID: "wash", Name: "Wash", Data: []byte(`{}`)}}); err != nil {
		t.Fatal(err)
	}
	s := New(core.New(plugin.Services{Store: db}), nil, nil, nil)
	testsqlite.CutShort(t, db, "FROM library_items")
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	s.titled(ctx, []agent.Download{{ID: "a", Directory: "loras", Name: "wash.safetensors"}, {ID: "b", Directory: "loras", Name: "ink.safetensors"}})
	if !strings.Contains(logs.String(), testsqlite.ErrCut.Error()) {
		t.Errorf("logged %q", logs.String())
	}
}
