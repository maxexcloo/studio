package tidy

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
	"github.com/maxexcloo/studio/internal/plugins/taste/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

func setPreferences(t *testing.T, s *Service, account int64, e preferences.PreferenceEdit) {
	t.Helper()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := preferences.Edit(t.Context(), tx, account, e)
		return err
	})
}

// service is made from learnt's, which shares its writer and embedder.
func service(t *testing.T) (*Service, accounts.Account) {
	deps, a := tastetest.New(t)
	write := &writer.Service{}
	return New(deps, learnt.New(deps, nil, write, func() {}), write), a
}

func pending(t *testing.T, s *Service, account int64) (out []Suggestion) {
	t.Helper()
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) (err error) {
		out, err = ReadSuggestions(t.Context(), tx, account, "status='pending'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func hear(t *testing.T, s *Service, account int64, source, text string) {
	t.Helper()
	if _, err := preferences.Heard(t.Context(), s.Store, account, source, text); err != nil {
		t.Fatal(err)
	}
}

// learntAsks are what the account keeps asking for and hasn't in its own preferences, as kind:phrase.
func learntAsks(t *testing.T, s *Service, account int64) (out []string) {
	t.Helper()
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		_, asks, err := preferences.Effective(t.Context(), tx, account)
		for _, a := range asks {
			out = append(out, a.Kind+":"+a.Phrase)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func decide(t *testing.T, s *Service, a accounts.Account, id int64, action string) {
	t.Helper()
	if _, err := s.Tool(t.Context(), a, fmt.Appendf(nil, `{"suggestion":%d,"action":%q}`, id, action)); err != nil {
		t.Fatal(err)
	}
}

func TestFirmLikesBecomeRulesOnlyWhenAccepted(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	setPreferences(t, s, a.ID, preferences.PreferenceEdit{
		Likes:    &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "neon"}, {Kind: "words", ID: "fog"}, {Kind: "words", ID: "rain"}, {Kind: "words", ID: "dusk"}}},
		Dislikes: &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "clutter"}}},
	})
	tastetest.JudgedMedia(t, s.Store, a.ID, "neon street at night", 29, 1)
	tastetest.JudgedMedia(t, s.Store, a.ID, "fog over a lake", 30, 0)
	tastetest.JudgedMedia(t, s.Store, a.ID, "rain on glass", 30, 0)
	tastetest.JudgedMedia(t, s.Store, a.ID, "dusk sky", 30, 0)
	tastetest.JudgedMedia(t, s.Store, a.ID, "a cluttered desk with clutter", 1, 29)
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
	if steering, _ := s.learnt.Steering(ctx, a.ID, "dream"); len(steering.Always.Refs) != 0 {
		t.Fatal("a suggestion changed taste before it was accepted")
	}
	// Taste changes only with what is accepted, or taken back once it was.
	var changes []string
	s.Publish = func(_ int64, _ string, value any) error {
		changes = append(changes, value.(plugin.TasteChange).Action)
		return nil
	}
	decide(t, s, a, first.ID, "accept")
	if steering, _ := s.learnt.Steering(ctx, a.ID, "dream"); !slices.Equal(steering.Always.Phrases(), []string{"neon"}) {
		t.Fatalf("accepting didn't make neon a rule: %v", steering.Always.Phrases())
	}
	decide(t, s, a, first.ID, "undo")
	if steering, _ := s.learnt.Steering(ctx, a.ID, "dream"); len(steering.Always.Refs) != 0 || !slices.Contains(steering.Likes.IDs("words"), "neon") {
		t.Fatalf("undo didn't put neon back as a plain like: %+v", steering)
	}

	// A refused one doesn't come back unless its evidence doubles.
	decide(t, s, a, first.ID, "refuse")
	if want := []string{"preferences", "preferences", "suggestions"}; !slices.Equal(changes, want) {
		t.Errorf("deciding changed %v, want %v", changes, want)
	}
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE status='pending'")
		return err
	})
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if slices.ContainsFunc(pending(t, s, a.ID), func(sg Suggestion) bool { return strings.Contains(sg.Title, "neon") }) {
		t.Fatal("a refused suggestion came back on the same evidence")
	}
	tastetest.JudgedMedia(t, s.Store, a.ID, "neon signs", 30, 0)
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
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
	s, a := service(t)
	ctx := t.Context()
	setPreferences(t, s, a.ID, preferences.PreferenceEdit{Likes: &taste.Side{Refs: []taste.Ref{
		{Kind: "words", ID: "red wool coat"}, {Kind: "words", ID: "long green coat"}, {Kind: "words", ID: "trench coat"}, {Kind: "words", ID: "harbour"}}}})
	s.writer.Write = func(_ context.Context, messages []radiance.ChatMessage) (string, error) {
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
	if _, err := s.DecideSuggestion(ctx, a, suggestionForm{suggestionNamed{waiting[0].ID}, decision{Action: "accept", Phrase: "long coats of any colour"}}); err != nil {
		t.Fatal(err)
	}
	var p preferences.Preferences
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		p, err = preferences.Read(ctx, tx, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got := p.Likes.IDs("words"); !slices.Equal(got, []string{"harbour", "long coats of any colour"}) {
		t.Fatalf("likes after generalising = %q", got)
	}

	// A phrase asked for that means the same as a like counts towards it rather than being learnt beside it.
	s.learnt.Embedder = fakeEmbedder{"long coats of any colour": {1, 0}, "overcoats": {.99, .1}, "harbour": {0, 1}}
	for i := range 3 {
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
	s, a := service(t)
	if err := s.tidy(t.Context(), a.ID); err != nil {
		t.Fatal(err)
	}
}

// An account that can't sign in is never due a look, so nothing is asked of a model for it.
func TestTidyLeavesDisabledAndDeletedAccountsAlone(t *testing.T) {
	t.Parallel()
	for _, state := range []string{"disabled", "deleted"} {
		s, a := service(t)
		hear(t, s, a.ID, "chat:a", "no hats")
		tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
			_, err := tx.Exec("UPDATE accounts SET "+state+"=1 WHERE id=?", a.ID)
			return err
		})
		if looked, _, err := s.Next(t.Context()); looked || err != nil {
			t.Errorf("a %s account was looked at: %t, %v", state, looked, err)
		}
	}
}

func TestGoneModelsAndLoRAsGoByTheirLibraryNames(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'loras','kept','Kept','','{}',0,1)`)
		return err
	})
	if err := s.Store.Models.ReplaceLibraryNames(t.Context(), []models.LibraryName{{Kind: "lora", Alias: "dtl_v2", ID: "dtl_v2", Name: "Detail Tweaker"}}); err != nil {
		t.Fatal(err)
	}
	setPreferences(t, s, a.ID, preferences.PreferenceEdit{Likes: &taste.Side{Refs: []taste.Ref{{Kind: "loras", ID: "dtl_v2"}, {Kind: "loras", ID: "old-grain"}}}})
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

func TestNonTeachingVerdictExcludedFromJudged(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	now := time.Now().UnixMilli()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		var id int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','local star','m',?,'dream','star') RETURNING id`, a.ID, now).Scan(&id); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,'neutral',?,0)`, id, now)
		return err
	})
	var judged []result
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		judged, err = readResults(ctx, tx, a.ID, "m.verdict IN ('star','hide') AND "+learnt.VerdictTeaches, judgedRead)
		return err
	}); err != nil || len(judged) != 0 {
		t.Fatalf("a non-teaching star should stay out of judged results: %+v %v", judged, err)
	}
}

// A learnt dislike becomes a rule only by the person accepting it, and goes where a rule of theirs says the same.
func TestALearntDislikeIsNeverARuleByItself(t *testing.T) {
	t.Parallel()
	s, a := service(t)
	ctx := t.Context()
	s.learnt.Embedder = fakeEmbedder{"hats": {1, 0}, "headwear": {.99, .1}}
	for i := range 3 {
		hear(t, s, a.ID, fmt.Sprintf("chat:%d", i), "no hats")
	}
	tastetest.JudgedMedia(t, s.Store, a.ID, "a sailor in hats", 0, 60)
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	waiting := pending(t, s, a.ID)
	if len(waiting) != 1 || waiting[0].Kind != "never" {
		t.Fatalf("suggestions = %+v", waiting)
	}
	if steering, err := s.learnt.Steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 0 {
		t.Fatalf("it was a rule before they accepted it: %q %v", steering.Phrases(), err)
	}
	decide(t, s, a, waiting[0].ID, "accept")
	if steering, err := s.learnt.Steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 1 {
		t.Fatalf("accepting it made %q %v", steering.Phrases(), err)
	}
	decide(t, s, a, waiting[0].ID, "undo")
	if steering, err := s.learnt.Steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 0 || !slices.Contains(steering.Dislikes.IDs("words"), "hats") {
		t.Fatalf("undo left %+v %v", steering, err)
	}
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"avoid:hats"}) {
		t.Fatalf("undo made what was learnt their own: %q", got)
	}

	setPreferences(t, s, a.ID, preferences.PreferenceEdit{Dislikes: &taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "headwear", Never: true}}}})
	if err := s.tidy(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if waiting := pending(t, s, a.ID); !slices.ContainsFunc(waiting, func(sg Suggestion) bool { return sg.Kind == "remove" && strings.Contains(sg.Title, "hats") }) {
		t.Errorf("a learnt dislike stays beside a rule that says the same: %+v", waiting)
	}
}
