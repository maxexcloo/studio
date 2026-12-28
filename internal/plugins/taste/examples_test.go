package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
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

// likedExamples are the example prompts Prompt Ideas sends its writer.
func likedExamples(t *testing.T, s *service, a store.Account) []string {
	t.Helper()
	var sent struct{ LikedExamples []string }
	chat := radiance.Model{ID: "cloud/text"}
	chat.Capabilities.Chat = true
	s.Cloud = &plugin.Cloud{
		Models: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{chat}, nil },
		Chat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			return `{"ideas":[{"label":"Gum Tree","brief":"Warm","prompt":"A gum tree in warm light"}]}`,
				json.Unmarshal([]byte(messages[1].Content), &sent)
		},
	}
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	s.Radiance = radiance.New(upstream.URL, "")
	a.Access = store.Access{Features: map[string]bool{"promptAssistant": true, "cloudModels": true}}
	if _, err := s.prompts(t.Context(), a, promptsForm{Model: "cloud/text"}); err != nil {
		t.Fatal(err)
	}
	return sent.LikedExamples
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
func TestPromptIdeasExamplesAreVaried(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	likeSubjects(t, s, a.ID)
	got := likedExamples(t, s, a)
	subjects := map[string]bool{}
	for _, prompt := range got {
		subjects[subjectOf(prompt)] = true
	}
	if len(got) != 5 || len(subjects) != 5 {
		t.Fatalf("%d examples of %d subjects, want 5 of 5:\n%s", len(got), len(subjects), strings.Join(got, "\n"))
	}
}

func TestExamplesRankByWeightThenByWhatTheyAdd(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name    string
		samples []sample
		want    []string
	}{
		{"the best liked comes first", []sample{{prompt: "misty forest", weight: 1}, {prompt: "harbour crane", weight: 3}},
			[]string{"harbour crane", "misty forest"}},
		{"equals keep the sampled order", []sample{{prompt: "misty forest", weight: 1}, {prompt: "harbour crane", weight: 1}},
			[]string{"misty forest", "harbour crane"}},
		{"another subject comes before a near-copy liked as much",
			[]sample{{prompt: "misty forest path", weight: 1}, {prompt: "misty forest trail", weight: 1}, {prompt: "harbour crane", weight: 1}},
			[]string{"misty forest path", "harbour crane", "misty forest trail"}},
		{"a barely liked subject waits behind a much better liked relative",
			[]sample{{prompt: "misty forest path", weight: 1}, {prompt: "misty forest trail", weight: 1}, {prompt: "harbour crane", weight: .1}},
			[]string{"misty forest path", "misty forest trail", "harbour crane"}},
		{"repeats, reorderings and prompts disliked more than liked are left out",
			[]sample{{prompt: "misty forest", weight: 1}, {prompt: "misty forest ", weight: 1}, {prompt: "Forest, misty", weight: 1},
				{prompt: "harbour crane", weight: 1}, {prompt: "harbour crane", weight: -1}, {prompt: "", weight: 1}},
			[]string{"misty forest"}},
		{"nothing liked", []sample{{prompt: "misty forest", weight: -1}}, []string{}},
	} {
		if got := examples(c.samples, 5); !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
