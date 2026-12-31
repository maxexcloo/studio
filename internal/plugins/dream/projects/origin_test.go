package projects

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/store/items"
)

// What Dream knows of an item goes missing quietly only when there is none; a fault is logged.
func TestAnOriginAFaultHidesIsLogged(t *testing.T) {
	g := dreamtest.NewShelf(t)
	s := New(&core.Service{Store: g.DB})
	item := items.Media{ID: 9, Origin: "dream", OriginRef: "9"}
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	if s.Origin(t.Context(), g.A.ID, item, item); logs.Len() != 0 {
		t.Errorf("an item without a card or project logged %s", logs.String())
	}
	g.Exec("ALTER TABLE dream_cards RENAME COLUMN question TO asked")
	g.Exec("ALTER TABLE dream_projects RENAME COLUMN styles TO styled")
	s.Origin(t.Context(), g.A.ID, item, item)
	for _, column := range []string{"question", "styles"} {
		if !strings.Contains(logs.String(), "no such column: "+column) {
			t.Errorf("logged %q without %s", logs.String(), column)
		}
	}
}
