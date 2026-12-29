package dream

import (
	"database/sql"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
)

// A new idea is offered at most a cue or two, by chance and never what Taste avoids, from the
// classic media until something is liked, and nothing of a basis's or brief's own look.
func TestIdeasAreOfferedAFewLooseCues(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	avoid := []string{"low angle", "high angle", "anime", "pixel art", "collage"}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		rng := seeded()
		base := prompts.Media.Values[:len(baseMedia)]
		counts, media := map[int]int{}, map[string]bool{}
		for i := range 400 {
			open, liked := i%2 == 0, i%4 < 2
			l, err := drawLook(ctx, tx, a.ID, open, liked, avoid, rng)
			if err != nil {
				return err
			}
			n := 0
			for _, cue := range []string{l.Medium, l.Framing, l.Expression, l.Gaze, l.Lighting, l.Palette, l.Mood} {
				if cue != "" {
					n++
				}
				if excluded(cue, avoid) {
					t.Fatalf("offered an avoided cue: %+v", l)
				}
			}
			counts[n]++
			media[l.Medium] = true
			if n > mostCues || l.Action != "" || l.Setting != "" || !open && l.Medium+l.Palette+l.Mood != "" || !liked && l.Medium != "" && !slices.Contains(base, l.Medium) {
				t.Fatalf("open %v, liked %v: unexpected cues %+v", open, liked, l)
			}
		}
		if counts[0] == 0 || counts[1] == 0 || counts[2] == 0 || len(media) < 5 {
			t.Errorf("the cues don't vary: %v, media %v", counts, media)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A card keeps only the cues its prompt took up, which Dream learns from.
func TestIdeasKeepTheCuesTheirPromptUsed(t *testing.T) {
	t.Parallel()
	l := look{Lighting: "neon light at night", Mood: "dreamlike"}
	for prompt, want := range map[string]look{
		"A cook leans over a pan as neon flickers across the night street.": {Lighting: l.Lighting},
		"A dreamlike kitchen by candlelight.":                               {Mood: l.Mood},
		"A cook leans over a pan.":                                          {},
	} {
		if got := l.took(prompt); got != want {
			t.Errorf("%q kept %+v, want %+v", prompt, got, want)
		}
	}
}
