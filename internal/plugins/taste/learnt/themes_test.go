package learnt

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func setPreferences(t *testing.T, s *Service, account int64, e preferences.PreferenceEdit) {
	t.Helper()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := preferences.Edit(t.Context(), tx, account, e)
		return err
	})
}

func themed(list []trait) (out []string) {
	for _, t := range list {
		if t.Kind == "themes" {
			out = append(out, t.Name)
		}
	}
	return out
}

func has(list []trait, kinds ...string) bool {
	return slices.ContainsFunc(list, func(t trait) bool { return slices.Contains(kinds, t.Kind) })
}

func TestLikedAndDislikedWorkIsGroupedByTheme(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	embedder := &tastetest.SceneEmbedder{}
	s.Embedder, s.model = embedder, "embed"
	asked := 0
	s.writer.Write = func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
		asked++
		var names []string
		for group := range strings.SplitSeq(messages[0].Content, "\nGroup ") {
			switch {
			case !strings.HasPrefix(group, "1:") && !strings.HasPrefix(group, "2:"):
			case strings.Contains(group, "harbor"):
				names = append(names, `"Boats in a quiet harbor"`)
			default:
				names = append(names, `"Cluttered office desks"`)
			}
		}
		return `{"names":[` + strings.Join(names, ",") + `]}`, nil
	}
	for _, when := range []string{"dawn", "noon", "dusk", "midnight"} {
		tastetest.JudgedNow(t, s.Store, a.ID, "a harbor at "+when, 2, 0)
		tastetest.JudgedNow(t, s.Store, a.ID, "a desk at "+when, 0, 2)
		tastetest.JudgedNow(t, s.Store, a.ID, "a meadow at "+when, 1, 1)
	}
	// One prompt run many times is no theme.
	tastetest.JudgedNow(t, s.Store, a.ID, "a kitchen", 9, 0)

	before, err := s.Explanation(ctx, a.ID)
	if err != nil || before.Lost == "" || !has(before.Liked, "words") {
		t.Fatalf("before it is grouped: %+v, %v", before, err)
	}
	if grouped, _, err := s.ThemesNext(ctx); !grouped || err != nil {
		t.Fatalf("grouped %t, %v", grouped, err)
	}
	found, err := s.Explanation(ctx, a.ID)
	if err != nil || found.Lost != "" {
		t.Fatalf("learnt %+v, %v", found, err)
	}
	if got := themed(found.Liked); !slices.Equal(got, []string{"Boats in a quiet harbor"}) {
		t.Errorf("likes %q", got)
	}
	if got := themed(found.Disliked); !slices.Equal(got, []string{"Cluttered office desks"}) {
		t.Errorf("dislikes %q", got)
	}
	if has(slices.Concat(found.Liked, found.Disliked), "words", "tags") {
		t.Errorf("words are learnt beside themes: %+v", found)
	}
	setPreferences(t, s, a.ID, preferences.PreferenceEdit{Areas: &[]string{"dream"}})
	steering, err := s.Steering(ctx, a.ID, "dream")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Join(steering.Lines(), "\n")
	if !strings.Contains(lines, "Likes Boats in a quiet harbor. Leans away from Cluttered office desks.") {
		t.Errorf("a writer is told %q", lines)
	}
	if len(steering.Themes) != 1 || !strings.HasPrefix(steering.Themes[0].Example, "a harbor at ") || len(steering.Limits().Lines()) != 0 {
		t.Errorf("themes %+v", steering.Themes)
	}

	// Nothing changed, so a refresh asks no model; a new like keeps the name.
	calls := embedder.Calls
	again := func() Learnt {
		t.Helper()
		if _, err := s.Refresh(ctx, a, struct{}{}); err != nil {
			t.Fatal(err)
		}
		if grouped, _, err := s.ThemesNext(ctx); !grouped || err != nil {
			t.Fatalf("grouped %t, %v", grouped, err)
		}
		out, err := s.Explanation(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if again(); asked != 1 || embedder.Calls != calls {
		t.Errorf("a refresh without news asked %d times and embedded %d", asked-1, embedder.Calls-calls)
	}
	tastetest.JudgedNow(t, s.Store, a.ID, "a harbor in fog", 1, 0)
	if out := again(); asked != 1 || !slices.Equal(themed(out.Liked), []string{"Boats in a quiet harbor"}) {
		t.Errorf("a grown theme was asked about %d times: %+v", asked-1, out)
	}

	// One the person took as their own is theirs, not learnt.
	setPreferences(t, s, a.ID, preferences.PreferenceEdit{Likes: &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "boats in a quiet harbor"}}}})
	s.Stale(a.ID)
	if out, _ := s.Explanation(ctx, a.ID); len(themed(out.Liked)) != 0 {
		t.Errorf("their own like is learnt too: %+v", out.Liked)
	}

	// A silent model keeps the themes and says so.
	embedder.Down = true
	tastetest.JudgedNow(t, s.Store, a.ID, "a harbor in snow", 1, 0)
	if out := again(); !strings.Contains(out.Lost, "didn't answer") || len(themed(out.Disliked)) != 1 {
		t.Errorf("with the model down: %+v", out)
	}
}

func TestThemesSayWhatFellBack(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	for i := range 6 {
		tastetest.JudgedNow(t, s.Store, a.ID, fmt.Sprintf("a harbor with %d wooden boats", i), 1, 0)
	}
	if out, err := s.Explanation(ctx, a.ID); err != nil || out.Lost != noEmbedding || !has(out.Liked, "words") || has(out.Liked, "themes") {
		t.Errorf("without an embedding model: %+v, %v", out, err)
	}
	s.Embedder, s.model = &tastetest.SceneEmbedder{}, "embed"
	s.Stale(a.ID)
	group := func() Learnt {
		t.Helper()
		if err := s.regroup(ctx, a.ID); err != nil {
			t.Fatal(err)
		}
		out, err := s.Explanation(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if out := group(); !strings.Contains(out.Lost, "10 different prompts") {
		t.Errorf("with little to go by: %+v", out)
	}
	for i := range 6 {
		tastetest.JudgedNow(t, s.Store, a.ID, fmt.Sprintf("a desk with %d wooden drawers", i), 0, 1)
	}
	s.writer.Write = func(context.Context, []radiance.ChatMessage) (string, error) { return "", errors.New("away") }
	out := group()
	if !strings.Contains(out.Lost, "go by their words") || !slices.Equal(themed(out.Liked), []string{"boats & harbor"}) {
		t.Errorf("without a text model: %+v", out)
	}
}

// An account whose work can't be grouped keeps its themes, says so, and waits for its next look, as any
// other does, so the rest get theirs.
func TestAFailedGroupingHoldsUpNoOtherAccount(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct{ kept, lost string }{
		"never grouped": {``, "Studio learns from single words for now, as grouping your work failed."},
		"grouped":       {`{"model":"embed","themes":[{"name":"Boats"}]}`, "These themes may be out of date, as grouping your work failed."},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, failing := service(t)
			ctx := t.Context()
			s.Embedder, s.model = &tastetest.SceneEmbedder{}, "embed"
			other, err := s.Store.Accounts.Account(ctx, "other", "Other")
			if err != nil {
				t.Fatal(err)
			}
			for _, a := range []int64{failing.ID, other.ID} {
				tastetest.JudgedNow(t, s.Store, a, "a harbor", 1, 0)
			}
			tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "INSERT INTO taste_themes SELECT ?1,?2,-1 WHERE ?2<>''; INSERT OR IGNORE INTO taste_themes VALUES (?3,'{}',0)", failing.ID, c.kept, other.ID)
				return err
			})
			said := func(account int64) string {
				t.Helper()
				out, err := s.Explanation(ctx, account)
				if err != nil {
					t.Fatal(err)
				}
				return out.Lost
			}
			// The profile is already open, and is told to read again.
			said(failing.ID)
			told := 0
			s.Publish = func(account int64, _ string, _ any) error {
				if account == failing.ID {
					told++
				}
				return nil
			}
			t.Run("fails", func(t *testing.T) {
				testsqlite.CutShort(t, s.Store, "WITH state AS")
				if grouped, _, err := s.ThemesNext(ctx); !grouped || err != nil {
					t.Fatalf("grouped %t, %v", grouped, err)
				}
			})
			if got := said(failing.ID); got != c.lost || told != 1 {
				t.Errorf("the profile says %q and was told %d times to read it, want %q", got, told, c.lost)
			}
			if grouped, _, err := s.ThemesNext(ctx); !grouped || err != nil || told != 1 {
				t.Errorf("the other account was grouped %t, %v", grouped, err)
			}
			if grouped, next, err := s.ThemesNext(ctx); grouped || err != nil || time.Until(next) < themeGap-time.Minute {
				t.Errorf("both looks should be done until %v: %t, %v", next, grouped, err)
			}
		})
	}
}

// Themes that can't be read are made afresh rather than failing at every look.
func TestUnreadableThemesAreMadeAfresh(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	s.Embedder, s.model = &tastetest.SceneEmbedder{}, "embed"
	tastetest.JudgedNow(t, s.Store, a.ID, "a harbor", 1, 0)
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_themes VALUES (?,'{"model":"embed","themes":"unread"}',0)`, a.ID)
		return err
	})
	if out, err := s.Explanation(ctx, a.ID); err != nil || !has(out.Liked, "words") {
		t.Errorf("the profile reads %+v, %v", out, err)
	}
	if grouped, _, err := s.ThemesNext(ctx); !grouped || err != nil {
		t.Fatalf("grouped %t, %v", grouped, err)
	}
	if out, known, err := s.grouping(ctx, a.ID); !known || err != nil || !strings.Contains(out.Lost, "10 different prompts") {
		t.Errorf("made %+v, %t, %v", out, known, err)
	}
}
