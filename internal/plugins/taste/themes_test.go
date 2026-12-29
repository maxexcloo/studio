package taste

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
	"github.com/maxexcloo/studio/internal/radiance"
)

// sceneEmbedder tells texts apart by the scene they name, each with a little of its own.
type sceneEmbedder struct {
	down  bool
	calls int
}

func (e *sceneEmbedder) Embed(_ context.Context, _ string, inputs []string) ([][]float64, error) {
	if e.down {
		return nil, errors.New("not loaded")
	}
	e.calls++
	out := make([][]float64, len(inputs))
	for i, text := range inputs {
		out[i] = make([]float64, 5)
		for n, scene := range []string{"harbor", "desk", "meadow", "kitchen"} {
			if strings.Contains(text, scene) {
				out[i][n] = 1
			}
		}
		out[i][4] = float64(len(text)%7) / 20
	}
	return out, nil
}

// judgedNow is judgedMedia dated now, as Taste reads only recent dislikes.
func judgedNow(t *testing.T, s *service, account int64, prompt string, liked, disliked int) {
	t.Helper()
	judgedMedia(t, s, account, prompt, liked, disliked)
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE media SET created_at=? WHERE created_at=0", time.Now().UnixMilli())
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
	s, a := tasteStore(t)
	ctx := t.Context()
	embedder := &sceneEmbedder{}
	s.embedder, s.model = embedder, "embed"
	asked := 0
	s.write = func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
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
		judgedNow(t, s, a.ID, "a harbor at "+when, 2, 0)
		judgedNow(t, s, a.ID, "a desk at "+when, 0, 2)
		judgedNow(t, s, a.ID, "a meadow at "+when, 1, 1)
	}
	// One prompt run many times is no theme.
	judgedNow(t, s, a.ID, "a kitchen", 9, 0)

	before, err := s.explanation(ctx, a.ID)
	if err != nil || before.Lost == "" || !has(before.Liked, "words") {
		t.Fatalf("before it is grouped: %+v, %v", before, err)
	}
	if grouped, _, err := s.themesNext(ctx); !grouped || err != nil {
		t.Fatalf("grouped %t, %v", grouped, err)
	}
	found, err := s.explanation(ctx, a.ID)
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
	setPreferences(t, s, a.ID, preferenceEdit{Areas: &[]string{"dream"}})
	steering, err := s.steering(ctx, a.ID, "dream")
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
	calls := embedder.calls
	again := func() learnt {
		t.Helper()
		if _, err := s.refresh(ctx, a, struct{}{}); err != nil {
			t.Fatal(err)
		}
		if grouped, _, err := s.themesNext(ctx); !grouped || err != nil {
			t.Fatalf("grouped %t, %v", grouped, err)
		}
		out, err := s.explanation(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if again(); asked != 1 || embedder.calls != calls {
		t.Errorf("a refresh without news asked %d times and embedded %d", asked-1, embedder.calls-calls)
	}
	judgedNow(t, s, a.ID, "a harbor in fog", 1, 0)
	if out := again(); asked != 1 || !slices.Equal(themed(out.Liked), []string{"Boats in a quiet harbor"}) {
		t.Errorf("a grown theme was asked about %d times: %+v", asked-1, out)
	}

	// One the person took as their own is theirs, not learnt.
	setPreferences(t, s, a.ID, preferenceEdit{Likes: &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "boats in a quiet harbor"}}}})
	s.stale(a.ID)
	if out, _ := s.explanation(ctx, a.ID); len(themed(out.Liked)) != 0 {
		t.Errorf("their own like is learnt too: %+v", out.Liked)
	}

	// A silent model keeps the themes and says so.
	embedder.down = true
	judgedNow(t, s, a.ID, "a harbor in snow", 1, 0)
	if out := again(); !strings.Contains(out.Lost, "didn't answer") || len(themed(out.Disliked)) != 1 {
		t.Errorf("with the model down: %+v", out)
	}
	if err := s.forget(ctx, a.ID, false); err != nil {
		t.Fatal(err)
	}
	if g, known, err := s.grouping(ctx, a.ID); known || len(g.Themes) > 0 || err != nil {
		t.Errorf("a reset keeps %+v, %v", g, err)
	}
}

func TestThemesSayWhatFellBack(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	for i := range 6 {
		judgedNow(t, s, a.ID, fmt.Sprintf("a harbor with %d wooden boats", i), 1, 0)
	}
	if out, err := s.explanation(ctx, a.ID); err != nil || out.Lost != noEmbedding || !has(out.Liked, "words") || has(out.Liked, "themes") {
		t.Errorf("without an embedding model: %+v, %v", out, err)
	}
	s.embedder, s.model = &sceneEmbedder{}, "embed"
	s.stale(a.ID)
	group := func() learnt {
		t.Helper()
		if err := s.regroup(ctx, a.ID); err != nil {
			t.Fatal(err)
		}
		out, err := s.explanation(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if out := group(); !strings.Contains(out.Lost, "10 different prompts") {
		t.Errorf("with little to go by: %+v", out)
	}
	for i := range 6 {
		judgedNow(t, s, a.ID, fmt.Sprintf("a desk with %d wooden drawers", i), 0, 1)
	}
	s.write = func(context.Context, []radiance.ChatMessage) (string, error) { return "", errors.New("away") }
	out := group()
	if !strings.Contains(out.Lost, "go by their words") || !slices.Equal(themed(out.Liked), []string{"boats & harbor"}) {
		t.Errorf("without a text model: %+v", out)
	}
}
