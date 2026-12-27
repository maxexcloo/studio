package dream

import (
	"database/sql"
	"slices"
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
			l, err := drawLook(ctx, tx, a.ID, true, false, true, false, false, nil, rng)
			if err != nil {
				return err
			}
			if l.Medium == prompts.Media.Values[0] || !slices.Contains(base, l.Medium) ||
				l.Framing == prompts.Compositions.Values[0] || l.Action == "" || l.Lighting == "" || l.Setting == "" || l.Subject == "" || l.Twist != "" {
				t.Fatalf("unexpected open look before any like: %+v", l)
			}
			if actionFixesFace(l.Action) && (l.Expression != "" || l.Gaze != "") {
				t.Fatalf("action %q should suppress expression/gaze, got %+v", l.Action, l)
			}
		}
		// A taste idea keeps its basis's medium but draws a fresh composition, action, setting and lighting.
		l, err := drawLook(ctx, tx, a.ID, false, false, false, false, true, nil, rng)
		if err != nil || l.Medium != "" || l.Mood != "" || l.Twist != "" || l.Framing == "" || l.Action == "" || l.Setting == "" || l.Lighting == "" {
			t.Fatalf("a taste idea should draw fresh framing, action, setting and lighting without overriding medium/mood: %+v %v", l, err)
		}
		// A project idea takes only framing (and optional expression/gaze), leaving setting/action/lighting to the brief.
		l, err = drawLook(ctx, tx, a.ID, false, true, false, false, true, nil, rng)
		if err != nil || l.Action != "" || l.Setting != "" || l.Lighting != "" || l.Medium != "" || l.Framing == "" {
			t.Fatalf("a project's idea should leave action, setting and lighting to the brief: %+v %v", l, err)
		}
		avoid := []string{"low angle", "high angle", "anime", "pixel art", "collage"}
		for range 40 {
			l, err := drawLook(ctx, tx, a.ID, true, false, true, false, true, avoid, rng)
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
