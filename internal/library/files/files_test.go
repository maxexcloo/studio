package files

import (
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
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
