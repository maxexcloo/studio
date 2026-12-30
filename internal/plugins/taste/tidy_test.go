package taste

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

func judgedMedia(t *testing.T, s *service, account int64, prompt string, liked, disliked int) {
	t.Helper()
	write(t, s, func(tx *sql.Tx) error {
		for i := range liked + disliked {
			verdict := "star"
			if i >= liked {
				verdict = "hide"
			}
			if _, err := tx.ExecContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',0,'composer',?)`, account, prompt, verdict); err != nil {
				return err
			}
		}
		return nil
	})
}

func setPreferences(t *testing.T, s *service, account int64, e preferenceEdit) {
	t.Helper()
	write(t, s, func(tx *sql.Tx) error {
		_, err := editPreferences(t.Context(), tx, account, e)
		return err
	})
}

func pending(t *testing.T, s *service, account int64) []Suggestion {
	t.Helper()
	p, err := s.profile(t.Context(), account)
	if err != nil {
		t.Fatal(err)
	}
	return p.Suggestions
}

func decide(t *testing.T, s *service, a accounts.Account, id int64, action string) {
	t.Helper()
	if _, err := s.tidyTool(t.Context(), a, fmt.Appendf(nil, `{"suggestion":%d,"action":%q}`, id, action)); err != nil {
		t.Fatal(err)
	}
}

func TestFirmLikesBecomeRulesOnlyWhenAccepted(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	setPreferences(t, s, a.ID, preferenceEdit{
		Likes:    &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "neon"}, {Kind: "words", ID: "fog"}, {Kind: "words", ID: "rain"}, {Kind: "words", ID: "dusk"}}},
		Dislikes: &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clutter"}}},
	})
	judgedMedia(t, s, a.ID, "neon street at night", 29, 1)
	judgedMedia(t, s, a.ID, "fog over a lake", 30, 0)
	judgedMedia(t, s, a.ID, "rain on glass", 30, 0)
	judgedMedia(t, s, a.ID, "dusk sky", 30, 0)
	judgedMedia(t, s, a.ID, "a cluttered desk with clutter", 1, 29)
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	waiting := pending(t, s, a.ID)
	if len(waiting) != tidyWaiting {
		t.Fatalf("waiting = %d, want at most %d", len(waiting), tidyWaiting)
	}
	first := waiting[0]
	if first.Kind != "always" || first.Title != "Always Include “neon”" || first.Preview == 0 {
		t.Fatalf("first suggestion = %+v", first)
	}
	if steering, _ := s.steering(ctx, a.ID, "dream"); len(steering.Always.Refs) != 0 {
		t.Fatal("a suggestion changed taste before it was accepted")
	}
	decide(t, s, a, first.ID, "accept")
	if steering, _ := s.steering(ctx, a.ID, "dream"); !slices.Equal(steering.Always.Phrases(), []string{"neon"}) {
		t.Fatalf("accepting didn't make neon a rule: %v", steering.Always.Phrases())
	}
	decide(t, s, a, first.ID, "undo")
	if steering, _ := s.steering(ctx, a.ID, "dream"); len(steering.Always.Refs) != 0 || !slices.Contains(steering.Likes.IDs("words"), "neon") {
		t.Fatalf("undo didn't put neon back as a plain like: %+v", steering)
	}

	// A refused one doesn't come back unless its evidence doubles.
	decide(t, s, a, first.ID, "refuse")
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE status='pending'")
		return err
	})
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if slices.ContainsFunc(pending(t, s, a.ID), func(sg Suggestion) bool { return strings.Contains(sg.Title, "neon") }) {
		t.Fatal("a refused suggestion came back on the same evidence")
	}
	judgedMedia(t, s, a.ID, "neon signs", 30, 0)
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE status='pending'")
		return err
	})
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(pending(t, s, a.ID), func(sg Suggestion) bool { return strings.Contains(sg.Title, "neon") }) {
		t.Fatalf("a refused suggestion didn't come back once its evidence doubled: %+v", pending(t, s, a.ID))
	}
}

func TestNarrowEntriesGeneraliseAndAskedPhrasesJoinBySense(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	setPreferences(t, s, a.ID, preferenceEdit{Likes: &taste.Side{Refs: []taste.Ref{
		{Kind: "words", ID: "red wool coat"}, {Kind: "words", ID: "long green coat"}, {Kind: "words", ID: "trench coat"}, {Kind: "words", ID: "harbour"}}}})
	s.write = func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
		if strings.Contains(messages[0].Content, "trench coat") {
			return `{"phrase":"long coats","replaces":[1,2,3]}`, nil
		}
		return `{"skip":true}`, nil
	}
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	waiting := pending(t, s, a.ID)
	if len(waiting) != 1 || waiting[0].Kind != "generalise" || waiting[0].Why != "Replaces “red wool coat”, “long green coat” and “trench coat”." {
		t.Fatalf("suggestions = %+v", waiting)
	}
	if _, err := s.decideSuggestion(ctx, a, suggestionForm{suggestionNamed{waiting[0].ID}, decision{Action: "accept", Phrase: "long coats of any colour"}}); err != nil {
		t.Fatal(err)
	}
	p, err := s.profile(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got := p.Preferences.Likes.IDs("words"); !slices.Equal(got, []string{"harbour", "long coats of any colour"}) {
		t.Fatalf("likes after generalising = %q", got)
	}

	// A phrase asked for that means the same as a like counts towards it rather than being learnt beside it.
	s.embedder = fakeEmbedder{"long coats of any colour": {1, 0}, "overcoats": {.99, .1}, "harbour": {0, 1}}
	for i := range learntAfter {
		hear(t, s, a.ID, fmt.Sprintf("chat:%d", i), "I love overcoats")
	}
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"want:overcoats"}) {
		t.Fatalf("learnt before comparing by sense = %q", got)
	}
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Fatalf("an asked phrase meaning the same as a like was learnt beside it: %q", got)
	}
}

type fakeEmbedder map[string][]float64

func (f fakeEmbedder) Embed(_ context.Context, _ string, inputs []string) ([][]float64, error) {
	out := make([][]float64, len(inputs))
	for i, text := range inputs {
		out[i] = f[text]
		if out[i] == nil {
			out[i] = []float64{-1, -1}
		}
	}
	return out, nil
}

func TestTidyRunsForAnAccountWithNoEntries(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	if err := s.tidy(t.Context(), a.ID); err != nil {
		t.Fatal(err)
	}
}

func TestGoneModelsAndLoRAsGoByTheirLibraryNames(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'loras','kept','Kept','','{}',0,1)`)
		return err
	})
	if err := s.Store.Models.ReplaceLibraryNames(t.Context(), []models.LibraryName{{Kind: "lora", Alias: "dtl_v2", ID: "dtl_v2", Name: "Detail Tweaker"}}); err != nil {
		t.Fatal(err)
	}
	setPreferences(t, s, a.ID, preferenceEdit{Likes: &taste.Side{Refs: []taste.Ref{{Kind: "loras", ID: "dtl_v2"}, {Kind: "loras", ID: "old-grain"}}}})
	if err := s.tidy(t.Context(), a.ID); err != nil {
		t.Fatal(err)
	}
	var titles []string
	for _, sg := range pending(t, s, a.ID) {
		titles = append(titles, sg.Title)
	}
	slices.Sort(titles)
	if want := []string{"Remove “Detail Tweaker”", "Remove “Old Grain”"}; !slices.Equal(titles, want) {
		t.Fatalf("suggestions = %q, want %q", titles, want)
	}
}

// An old cast waits in the profile for Dream's migration, whatever is edited while Dream is off.
func TestAnOldCastOutlivesEdits(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO taste_profiles VALUES (?,'{"cast":["an old diver"],"areas":["dream"]}')`, a.ID)
		return err
	})
	setPreferences(t, s, a.ID, preferenceEdit{Areas: &[]string{"writing"}})
	var cast, areas string
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT value->'$.cast',value->'$.areas' FROM taste_profiles WHERE account_id=?", a.ID).Scan(&cast, &areas)
	}); err != nil || cast != `["an old diver"]` || areas != `["writing"]` {
		t.Fatalf("cast %s, areas %s: %v", cast, areas, err)
	}
}
