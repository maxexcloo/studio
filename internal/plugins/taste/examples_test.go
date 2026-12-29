package taste

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
)

// variedSubjects are a made-up account's subjects, each with what changes from one like to the next.
var variedSubjects = []struct{ name, prompt string }{
	{"lighthouse", "a white lighthouse on a basalt headland, %s, waves breaking below, %s"},
	{"tram", "an old green tram climbing a cobbled hill, %s, wet rails, %s"},
	{"baker", "an elderly baker dusting loaves with flour, %s, brick oven behind, %s"},
	{"kelpie", "a kelpie leaping over a dry creek bed, %s, red dust hanging, %s"},
	{"greenhouse", "an abandoned greenhouse overgrown with ferns, %s, cracked panes, %s"},
	{"astronaut", "an astronaut resting beside a silent rover, %s, long shadows, %s"},
}

// likeSubjects gives the account 360 likes: 240 across 120 days in runs of four near-copies, the
// subjects in turn, then today's 120, all of lighthouses.
func likeSubjects(t *testing.T, s *service, account int64) {
	t.Helper()
	skies := []string{"storm clouds building", "clear winter dawn", "thick sea fog", "burning orange dusk", "pale noon haze"}
	views := []string{"seen from far off", "tight on the textures", "from directly overhead", "through a rain-streaked window", "low angle, wide lens"}
	touches := []string{"film grain", "crisp detail", "soft focus", "muted colors"}
	now := time.Now()
	write(t, s, func(tx *sql.Tx) error {
		for i := range 360 {
			run := i / 4
			subject, at := run%len(variedSubjects), now.Add(-time.Duration(240-i)*12*time.Hour)
			if i >= 240 {
				subject, at = 0, now.Add(-time.Duration(360-i)*time.Minute)
			}
			prompt := fmt.Sprintf(variedSubjects[subject].prompt, skies[run/6%5], views[(run/6+run)%5]) + ", " + touches[i%4]
			if _, err := tx.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
				VALUES (?,'image',?,1,1,0,'image/png',?,'m',?,'composer','star')`, account, fmt.Sprint(i), prompt, at.UnixMilli()); err != nil {
				return err
			}
		}
		return nil
	})
}

func subjectOf(prompt string) string {
	for _, s := range variedSubjects {
		if strings.Contains(prompt, s.name) {
			return s.name
		}
	}
	return ""
}

// Likes of one run and one subject, the newest and most, leave room for the account's others.
func TestIdeasAreShownVariedLikes(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	likeSubjects(t, s, a.ID)
	s.Taste = &plugin.Taste{Steering: s.steering, Inspiration: func(ctx context.Context, f taste.Facts, account int64, area string) ([]taste.Liked, error) {
		return Inspiration(ctx, s.Store, f, account, area)
	}}
	brief, err := s.IdeasBrief(t.Context(), a, "suggestions", "image")
	if err != nil {
		t.Fatal(err)
	}
	subjects := map[string]bool{}
	for _, prompt := range brief.Likes {
		subjects[subjectOf(prompt)] = true
	}
	if len(brief.Likes) != 6 || len(subjects) < 5 {
		t.Fatalf("%d likes of %d subjects, want 6 of at least 5:\n%s", len(brief.Likes), len(subjects), strings.Join(brief.Likes, "\n"))
	}
}
