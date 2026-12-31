package assistant

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// queueing gives s a queue whose images never finish.
func queueing(t *testing.T, s *Service) {
	t.Helper()
	hub := events.New()
	files, err := media.New(filepath.Join(t.TempDir(), "studio"), s.Store, hub)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	s.Queue = queue.New(ctx, s.Store, files, hub, map[string]queue.Provider{"image": endless{}})
	t.Cleanup(func() { cancel(); s.Queue.Wait() })
}

const redShed = "A gum tree beside a red shed"

// tasted is a service whose account's taste is full, with its writer's replies.
func tasted(t *testing.T, replies ...string) (*Service, accounts.Account, *[][]radiance.ChatMessage) {
	s, a, asked := replying(t, replies...)
	s.Enabled = func(id string) bool { return id == "taste" }
	words := func(id string, always, never bool) taste.Side {
		return taste.Side{Refs: []taste.Ref{{Kind: "words", ID: id, Always: always, Never: never}}}
	}
	likes, dislikes := words("a welder", false, false), words("clutter", false, false)
	likes.Text, dislikes.Text = "Shipyards at night", "Busy scenes"
	s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{On: true, Likes: likes, Dislikes: dislikes, Learnt: "Likes portraits.",
		Always: words("film grain", true, false), Never: words("hats", false, true)}}})
	return s, a, asked
}

// A writer that carries out a direct change or remakes an item sees what to include and keep out,
// never what the person likes, which it would copy over the subject. One with something left to
// choose, variations and More Like This among them, sees both.
func TestOnlyDirectChangesSeeTastesLimitsAlone(t *testing.T) {
	t.Parallel()
	image := capability.Set{Kind: "image"}
	change := func(mode ChangeAction) func(*testing.T, *Service, accounts.Account) error {
		return func(t *testing.T, s *Service, a accounts.Account) error {
			_, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", Mode: mode, Prompt: redShed, Change: "at dusk"}, nil, image)
			return err
		}
	}
	vary := func(change string) func(*testing.T, *Service, accounts.Account) error {
		return func(t *testing.T, s *Service, a accounts.Account) error {
			_, err := s.vary(t.Context(), a, Input{Model: "cloud/talker", Prompt: redShed, Change: change}, nil, image, nil)
			return err
		}
	}
	assist := func(input Input) func(*testing.T, *Service, accounts.Account) error {
		return func(t *testing.T, s *Service, a accounts.Account) error {
			a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			s.Radiance = radiance.New(upstream.URL, "")
			input.Model, input.Prompt = "cloud/talker", redShed
			_, err := s.Assist(t.Context(), a, input)
			return err
		}
	}
	const (
		one = `{"action":"recreate","prompt":"A gum tree beside a red shed at dusk","text":"A gum tree beside a red shed at dusk"}`
	)
	for name, c := range map[string]struct {
		reply string
		write func(*testing.T, *Service, accounts.Account) error
		likes bool
	}{
		"a composer change": {one, change(""), false},
		"a recreation":      {one, change(ActionRecreate), false},
		"an edit":           {one, change(ActionEdit), false},
		"variations":        {"", vary("weather"), true},
		"blank variations":  {"", vary(""), true},
		"a fix":             {one, assist(Input{Action: "fix", Issue: "The shed is blue"}), false},
		"Tidy":              {one, assist(Input{Action: "rewrite", TemplateID: tidyStyle}), false},
		"an add-on alone":   {one, assist(Input{Action: "rewrite", AddOns: &[]string{"improve:fix"}}), false},
		"Creative":          {one, assist(Input{Action: "rewrite", TemplateID: "improve:creative"}), true},
		"a described picture": {one, func(t *testing.T, s *Service, a accounts.Account) error {
			s.Assistant = &radiance.Assistant{Model: "cloud/talker", CloudChat: func(ctx context.Context, model string, messages []radiance.ChatMessage) (string, error) {
				reply, err := s.Cloud.Converse(ctx, model, messages, nil, nil)
				return reply.Content, err
			}}
			_, err := s.writePrompt(t.Context(), a, nil, items.Media{Kind: "image"}, redShed, "flux", image)
			return err
		}, false},
		"More Like This": {"", func(t *testing.T, s *Service, a accounts.Account) error {
			a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
			queueing(t, s)
			item := items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png", Prompt: redShed, Model: "m"}
			if _, err := s.Store.Items.IngestMedia(t.Context(), "fixture", &item); err != nil {
				return err
			}
			_, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Count: 1, Model: "cloud/talker"})
			return err
		}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := tasted(t, c.reply)
			if err := c.write(t, s, a); err != nil {
				t.Fatal(err)
			}
			// Ideas are told in the request, and other writers in their instruction.
			told := (*asked)[0][0].Content + (*asked)[0][1].Content
			for _, limit := range []string{"film grain", "hats", "clutter", "Busy scenes"} {
				if !strings.Contains(told, limit) {
					t.Errorf("the writer wasn't told %q:\n%s", limit, told)
				}
			}
			for _, like := range []string{"a welder", "Shipyards at night", "Likes portraits."} {
				if strings.Contains(told, like) != c.likes {
					t.Errorf("told %q is %v, want %v:\n%s", like, !c.likes, c.likes, told)
				}
			}
		})
	}
}

// A template's writer reads whose picture it is first in its direction, and how that subject acts once
// before anything of the prompt's own.
func TestAChangeKeepsTheSubject(t *testing.T) {
	t.Parallel()
	s, a, asked := tasted(t, `{"prompt":"one"}`, `{"prompt":"two"}`)
	paparazzi, err := templates.Find(t.Context(), nil, a, "change", "change:paparazzi")
	if err != nil {
		t.Fatal(err)
	}
	direction, err := paparazzi.Direction(t.Context(), s.Store, a, string(ActionRecreate), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, prompt := range []string{redShed, "A ginger cat asleep on a windowsill"} {
		if _, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", Mode: ActionRecreate, Prompt: prompt, Change: direction, template: paparazzi},
			nil, capability.Set{Kind: "image"}); err != nil {
			t.Fatal(err)
		}
	}
	first, second := (*asked)[0], (*asked)[1]
	lead, err := templates.Template{Kind: "change"}.Direction(t.Context(), s.Store, a, "", nil)
	if err != nil || lead == "" {
		t.Fatalf("a change with no words of its own leads with %q: %v", lead, err)
	}
	if first[1].Content != direction || !strings.HasPrefix(direction, lead) || strings.Count(first[0].Content, prompts.KeepSubject) != 1 {
		t.Fatalf("the writer wasn't told once whose picture it is and how they act: %+v", first)
	}
	// Two prompts changed the same way share all but themselves, for prefix caching.
	start, _, found := strings.Cut(first[0].Content, redShed)
	if !found || !strings.HasPrefix(second[0].Content, start) || !strings.Contains(start, prompts.KeepSubject) {
		t.Errorf("the two writers share no prefix up to their prompts:\n%s", first[0].Content)
	}
}
