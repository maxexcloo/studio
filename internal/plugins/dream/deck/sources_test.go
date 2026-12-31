package deck

import (
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Each source is counted apart, what Dream set aside itself apart from what the person disliked, by when
// the cards were made and for the account that asks alone.
func TestSourceRatesTellWhatBecameOfEachSource(t *testing.T) {
	t.Parallel()
	g := dreamtest.NewShelf(t)
	day := time.Date(2026, 12, 10, 12, 0, 0, 0, time.Local)
	judged := func(source, by string, at time.Time, choices ...string) {
		card := g.Card("image", source, "decided", map[string]any{"decided_by": by, "created_at": at.UnixMilli()})
		for _, choice := range choices {
			g.Choose(card, g.Image("a lantern", nil), choice)
		}
	}
	judged("explore", "you", day, "like")
	judged("explore", "you", day, "pass")
	judged("explore", "dream", day, "pass")
	judged("love", "you", day, "keep", "pass")
	judged("love", "you", day.AddDate(0, 0, -5), "like", "like")
	g.Choose(g.Card("image", "taste", "ready", map[string]any{"created_at": day.UnixMilli()}), g.Image("a lantern", nil), "")

	s := New(&core.Service{Store: g.DB, Core: dreamtest.Tasted(g.DB, nil)})
	out, err := s.SourceRates(t.Context(), g.A, SourceRatesQuery{Since: "2026-12-10", Until: "2026-12-11"})
	want := []wire.SourceRate{{Kind: "image", Source: "explore", Cards: 3, Liked: 1, Disliked: 1, SetAside: 1}, {Kind: "image", Source: "love", Cards: 1, Accepted: 1, Disliked: 1}}
	if err != nil || !slices.Equal(out.Sources, want) {
		t.Errorf("sources of one day: %+v %v", out.Sources, err)
	}
	if out, err = s.SourceRates(t.Context(), g.A, SourceRatesQuery{Until: day.Add(time.Hour).Format(time.RFC3339)}); err != nil || len(out.Sources) != 2 || out.Sources[1].Liked != 2 {
		t.Errorf("the 30 days before a time: %+v %v", out.Sources, err)
	}
	if out, err = s.SourceRates(t.Context(), accounts.Account{ID: g.A.ID + 1}, SourceRatesQuery{Since: "2026-12-01"}); err != nil || len(out.Sources) != 0 {
		t.Errorf("another account's cards showed: %+v %v", out.Sources, err)
	}
	for _, wrong := range []SourceRatesQuery{{Since: "lately"}, {Since: "2026-12-11", Until: "2026-12-10"}} {
		if _, err := s.SourceRates(t.Context(), g.A, wrong); err == nil {
			t.Errorf("%+v should be refused", wrong)
		}
	}
}
