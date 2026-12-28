package dream

import (
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
)

// A new idea takes the medium and composition Dream's latest ideas have had least of, keeps
// novelty media until something is liked and twists to exploring, and avoids expression/action contradictions.
func TestIdeasVaryTheirMediumAndComposition(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for range 6 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single','image','decided','p','fixture',0,'explore',json_object('medium',?,'framing',?))`,
				a.ID, prompts.Media.Values[0], prompts.Compositions.Values[0]); err != nil {
				return err
			}
		}
		rng := seeded()
		base := prompts.Media.Values[:len(baseMedia)]
		for range 20 {
			l, err := drawLook(ctx, tx, a.ID, true, true, false, false, nil, rng)
			if err != nil {
				return err
			}
			if l.Medium == prompts.Media.Values[0] || !slices.Contains(base, l.Medium) ||
				l.Framing == prompts.Compositions.Values[0] || l.Action == "" || l.Lighting == "" || l.OtherLighting == "" || l.OtherLighting == l.Lighting || l.Setting == "" || l.Subject == "" || l.Twist != "" {
				t.Fatalf("unexpected open look before any like: %+v", l)
			}
			if actionFixesFace(l.Action) && (l.Expression != "" || l.Gaze != "") {
				t.Fatalf("action %q should suppress expression/gaze, got %+v", l.Action, l)
			}
		}
		// A taste or project idea keeps its basis's medium but draws a fresh composition, action, setting and lighting.
		l, err := drawLook(ctx, tx, a.ID, false, false, false, true, nil, rng)
		if err != nil || l.Medium != "" || l.Mood != "" || l.Twist != "" || l.Framing == "" || l.Action == "" || l.Setting == "" || l.Lighting == "" {
			t.Fatalf("a taste idea should draw fresh framing, action, setting and lighting without overriding medium/mood: %+v %v", l, err)
		}
		// Whether for a project or not, ideas go somewhere new each time.
		places := map[string]bool{}
		for i := range 100 {
			l, err := drawLook(ctx, tx, a.ID, i%2 == 0, false, false, false, nil, rng)
			if err != nil {
				return err
			}
			places[l.Setting] = true
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single','image','ready','p','fixture',0,'project',json_object('setting',?,'action',?))`, a.ID, l.Setting, l.Action); err != nil {
				return err
			}
		}
		if len(places) < 95 {
			t.Errorf("100 ideas went to %d places", len(places))
		}
		avoid := []string{"low angle", "high angle", "anime", "pixel art", "collage"}
		for range 40 {
			l, err := drawLook(ctx, tx, a.ID, true, true, false, true, avoid, rng)
			if err != nil {
				return err
			}
			if excluded(l.Framing, avoid) || excluded(l.Medium, avoid) {
				t.Fatalf("drawLook picked an avoided option: %+v", l)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !actionFixesFace("asleep where they sat down") || !actionFixesFace("dozing against a window") || actionFixesFace("tying a shoelace") {
		t.Fatal("actionFixesFace did not match expected face-locking actions")
	}
}

// An idea offered two lights keeps the one its prompt used, which Dream learns from, and the first
// where the prompt tells neither.
func TestIdeasKeepTheLightTheirPromptUsed(t *testing.T) {
	t.Parallel()
	l := look{Lighting: "candlelight or firelight", OtherLighting: "neon light at night"}
	for prompt, want := range map[string]string{
		"A cook leans over a pan as neon flickers across the night street.": l.OtherLighting,
		"A cook leans over a pan by candlelight.":                           l.Lighting,
		"A cook leans over a pan.":                                          l.Lighting,
	} {
		if got := l.lit(prompt).Lighting; got != want {
			t.Errorf("%q kept %q, want %q", prompt, got, want)
		}
	}
	if raw, _ := json.Marshal(l); strings.Contains(string(raw), "neon") {
		t.Errorf("a card should keep only the light it used: %s", raw)
	}
}
