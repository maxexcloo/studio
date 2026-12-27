package dream

import (
	"database/sql"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
)

// A new idea takes the medium and composition Dream's latest ideas have had least of, gates
// novelty media and twists on taste/exploration, and avoids expression/action contradictions.
func TestIdeasVaryTheirMediumAndComposition(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	photoLikes := []taste.Liked{
		{Prompt: "A candid 35mm photograph of a baker at dawn."},
		{Prompt: "A candid smartphone photo of a street corner."},
		{Prompt: "A candid 35mm film photograph of a harbour."},
	}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for range 6 {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,inputs)
				VALUES (?,'single','image','decided','p','fixture',0,'explore',json_object('medium',?,'framing',?))`,
				a.ID, prompts.Media.Values[0], prompts.Compositions.Values[0]); err != nil {
				return err
			}
		}
		rng := seeded()
		photoAllowed := make([]string, len(photoMedia))
		for i, o := range photoMedia {
			photoAllowed[i] = o.value
		}
		for range 20 {
			l, err := drawLook(ctx, tx, a.ID, true, true, false, photoLikes, nil, nil, rng)
			if err != nil {
				return err
			}
			if l.Medium == prompts.Media.Values[0] || !slices.Contains(photoAllowed, l.Medium) ||
				l.Framing == prompts.Compositions.Values[0] || l.Action == "" || l.Lighting == "" || l.Setting == "" || l.Subject == "" || l.Twist != "" {
				t.Fatalf("unexpected open look for photo taste: %+v", l)
			}
			if actionFixesFace(l.Action) && (l.Expression != "" || l.Gaze != "") {
				t.Fatalf("action %q should suppress expression/gaze, got %+v", l.Action, l)
			}
		}
		// A taste or project idea keeps its basis's medium but draws a fresh composition, action, setting and lighting.
		l, err := drawLook(ctx, tx, a.ID, false, false, false, photoLikes, nil, nil, rng)
		if err != nil || l.Medium != "" || l.Mood != "" || l.Twist != "" || l.Framing == "" || l.Action == "" || l.Setting == "" || l.Lighting == "" {
			t.Fatalf("a taste idea should draw fresh framing, action, setting and lighting without overriding medium/mood: %+v %v", l, err)
		}
		// Whether for a project or not, ideas go somewhere new each time.
		places := map[string]bool{}
		for i := range 100 {
			l, err := drawLook(ctx, tx, a.ID, i%2 == 0, false, false, nil, nil, nil, rng)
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
		avoid := []string{"low angle", "high angle", "anime"}
		for range 40 {
			l, err := drawLook(ctx, tx, a.ID, true, true, false, nil, nil, avoid, rng)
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
