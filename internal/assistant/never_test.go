package assistant

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

var noHats = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats", Never: true}}}}}})

// neverHats is a service whose account never wants hats, with its writer's replies.
func neverHats(t *testing.T, replies ...string) (*Service, accounts.Account, func() []string) {
	s, a, asked := replying(t, replies...)
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Core = noHats
	// said is the last message of each request to the writer.
	return s, a, func() (said []string) {
		for _, messages := range *asked {
			said = append(said, messages[len(messages)-1].Content)
		}
		return said
	}
}

// What Studio writes for an edit, a change or Iterate never holds a Never word, unless the prompt
// changed or the person's own change does.
func TestNeverCoversWhatStudioWrites(t *testing.T) {
	t.Parallel()
	const (
		hatted = `{"prompt":"a sailor in a wide hat at dusk"}`
		plain  = `{"prompt":"a sailor at dusk"}`
	)
	image := capability.Set{Kind: "image"}
	change := func(mode rewriting.Action) func(*Service, accounts.Account, Input) (string, error) {
		return func(s *Service, a accounts.Account, input Input) (string, error) {
			input.Mode = mode
			draft, err := s.askChange(t.Context(), a, input, nil, image)
			return string(draft.Patch["prompt"]), err
		}
	}
	for name, write := range map[string]func(*Service, accounts.Account, Input) (string, error){
		"recreate": change(rewriting.ActionRecreate),
		"edit":     change(rewriting.ActionEdit),
	} {
		for _, c := range []struct {
			name, prompt, change string
			stands               bool
		}{
			{"the writer's word", "a sailor", "make it moodier", false},
			{"a typed change", "a sailor", "give them a hat", true},
			{"an older prompt", "a sailor in a hat", "make it moodier", true},
		} {
			t.Run(name+" "+c.name, func(t *testing.T) {
				t.Parallel()
				s, a, said := neverHats(t, hatted, plain)
				got, err := write(s, a, Input{Model: "cloud/talker", Prompt: c.prompt, Change: c.change})
				if err != nil {
					t.Fatal(err)
				}
				asked := said()
				if c.stands && (len(asked) != 1 || !strings.Contains(got, "hat")) {
					t.Fatalf("the person's word should stand: %q after %q", got, asked)
				}
				if !c.stands && (len(asked) != 2 || !strings.Contains(asked[1], `"hats"`) || strings.Contains(got, "hat")) {
					t.Fatalf("a Never word should be written out: %q after %q", got, asked)
				}
			})
		}
	}
}

// Ideas, and the prompts of Iterate and More Like This written from them, keep to Never too, except for
// what the prompt they start from or the person's own change holds.
func TestIdeasKeepToNever(t *testing.T) {
	t.Parallel()
	iterate := func(change string) func(*testing.T, *Service, accounts.Account, string) (string, error) {
		return func(t *testing.T, s *Service, a accounts.Account, prompt string) (string, error) {
			draft, err := s.vary(t.Context(), a, Input{Model: "cloud/talker", Prompt: prompt, Change: change, Variants: 2}, nil, capability.Set{Kind: "image"}, nil)
			return strings.Join(draft.Variations, " "), err
		}
	}
	more := func(t *testing.T, s *Service, a accounts.Account, prompt string) (string, error) {
		a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
		queueing(t, s)
		item := items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png", Prompt: prompt, Model: "m"}
		if _, err := s.Store.Items.IngestMedia(t.Context(), "fixture", &item); err != nil {
			return "", err
		}
		jobs, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Count: 2, Model: "cloud/talker"})
		got := ""
		for _, job := range jobs {
			got += string(job.Request)
		}
		return got, err
	}
	for name, c := range map[string]struct {
		prompt string
		write  func(*testing.T, *Service, accounts.Account, string) (string, error)
		stands bool
	}{
		"iterate, the writer's word": {"a sailor", iterate("make it moodier"), false},
		"iterate, a typed change":    {"a sailor", iterate("give them a hat"), true},
		"iterate, an older prompt":   {"a sailor in a hat", iterate("make it moodier"), true},
		"more, the writer's word":    {"a sailor", more, false},
		"more, an older prompt":      {"a sailor in a hat", more, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := compiling(t, []string{"in a wide hat on a sunlit harbor wall", "hauling an orange net through heavy rain"}, func(idea string) string { return "a sailor " + idea })
			s.Enabled, s.Core = func(id string) bool { return id == "taste" }, noHats
			got, err := c.write(t, s, a, c.prompt)
			if err != nil || !strings.Contains(got, "orange net") || strings.Contains(got, "wide hat") != c.stands {
				t.Fatalf("wrote %q: %v", got, err)
			}
			if again := asked()[1]; !c.stands && !strings.Contains(again[len(again)-1].Content, `"hats"`) {
				t.Errorf("the writer should be told why its idea can't be used: %+v", again)
			}
		})
	}
}
