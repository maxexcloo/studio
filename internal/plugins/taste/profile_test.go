package taste

import (
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
)

func TestAProfileListsTidyUps(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_profiles VALUES (?,'{"likes":{"text":"","refs":[{"kind":"words","id":"fog"}]},"areas":["dream"]}')`, a.ID)
		return err
	})
	tastetest.JudgedMedia(t, s.Store, a.ID, "fog over a lake", 30, 0)
	if looked, _, err := s.tidy.Next(ctx); !looked || err != nil {
		t.Fatalf("looked %t, %v", looked, err)
	}
	p, err := s.profile.ReadProfile(ctx, a, plugin.None{})
	if err != nil || len(p.Suggestions) != 1 || p.Suggestions[0].Title != "Always Include “fog”" {
		t.Fatalf("suggestions = %+v, %v", p.Suggestions, err)
	}
	if _, err := s.tidy.Tool(ctx, a, fmt.Appendf(nil, `{"suggestion":%d,"action":"accept"}`, p.Suggestions[0].ID)); err != nil {
		t.Fatal(err)
	}
	p, err = s.profile.ReadProfile(ctx, a, plugin.None{})
	always, _ := p.Preferences.Likes.Split()
	if err != nil || len(p.Suggestions) != 0 || !slices.Equal(always.Phrases(), []string{"fog"}) {
		t.Fatalf("once accepted: %+v, %v", p, err)
	}
}

func TestAResetForgetsThemesAndCreations(t *testing.T) {
	t.Parallel()
	deps, a := tastetest.New(t)
	deps.Models.Embedding = "embed"
	s := newService(deps, &tastetest.SceneEmbedder{})
	ctx := t.Context()
	for _, when := range []string{"dawn", "noon", "dusk", "midnight", "first light"} {
		tastetest.JudgedNow(t, deps.Store, a.ID, "a harbor at "+when, 2, 0)
		tastetest.JudgedNow(t, deps.Store, a.ID, "a desk at "+when, 0, 2)
	}
	tastetest.Write(t, deps.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','a meadow','m',?,'composer','neutral')`, a.ID, time.Now().AddDate(0, 0, -2).UnixMilli())
		return err
	})
	if grouped, _, err := s.learnt.ThemesNext(ctx); !grouped || err != nil {
		t.Fatalf("grouped %t, %v", grouped, err)
	}
	themes := func() (n int) {
		t.Helper()
		if err := deps.Store.Read(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM taste_themes t,json_each(t.value,'$.themes') WHERE t.account_id=?", a.ID).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if p, err := s.profile.ReadProfile(ctx, a, plugin.None{}); err != nil || p.Learnt.Creations != 1 || p.Learnt.Samples != 20 || themes() != 2 {
		t.Fatalf("before a reset, %d themes: %+v, %v", themes(), p.Learnt, err)
	}
	if _, err := s.profile.ResetLearnt(ctx, a, plugin.None{}); err != nil {
		t.Fatal(err)
	}
	s.learnt.Stale(a.ID)
	if p, err := s.profile.ReadProfile(ctx, a, plugin.None{}); err != nil || p.Learnt.Creations != 0 || p.Learnt.Samples != 0 || themes() != 0 {
		t.Errorf("a reset keeps %d themes: %+v, %v", themes(), p.Learnt, err)
	}
}
