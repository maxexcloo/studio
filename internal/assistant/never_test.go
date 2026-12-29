package assistant

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// neverHats is a service whose account never wants hats, with its writer's replies.
func neverHats(t *testing.T, replies ...string) (*Service, store.Account, func() []string) {
	s, a, asked := replying(t, replies...)
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Taste = &plugin.Taste{Steering: func(context.Context, int64, string) (taste.Steering, error) {
		return taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "hats", Never: true}}}}, nil
	}}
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
		hatted = `{"prompt":"a sailor in a wide hat at dusk","variations":["a sailor in a hat","a sailor in a straw hat"]}`
		plain  = `{"prompt":"a sailor at dusk","variations":["a sailor at dusk","a sailor hauling an orange net"]}`
	)
	image := queue.Capabilities{Kind: "image"}
	change := func(mode ChangeAction) func(*Service, store.Account, AssistantInput) (string, error) {
		return func(s *Service, a store.Account, input AssistantInput) (string, error) {
			input.Mode = mode
			draft, err := s.askChange(t.Context(), a, input, nil, image)
			return string(draft.Patch["prompt"]) + strings.Join(draft.Variations, " "), err
		}
	}
	for name, write := range map[string]func(*Service, store.Account, AssistantInput) (string, error){
		"recreate": change(ActionRecreate),
		"edit":     change(ActionEdit),
		"iterate": func(s *Service, a store.Account, input AssistantInput) (string, error) {
			draft, err := s.vary(t.Context(), a, input, image)
			return strings.Join(draft.Variations, " "), err
		},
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
				got, err := write(s, a, AssistantInput{Model: "cloud/talker", Prompt: c.prompt, Change: c.change})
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

// More Like This queues no prompt with a Never word its picture lacks.
func TestMoreLikeThisKeepsToNever(t *testing.T) {
	t.Parallel()
	const scenes = `{"prompts":["a sailor in a wide hat mends an orange net on a sunlit harbor wall"]}`
	for prompt, asks := range map[string]int{"a sailor": 2, "a sailor in a hat": 1} {
		t.Run(prompt, func(t *testing.T) {
			t.Parallel()
			s, a, said := neverHats(t, scenes, `{"prompts":["a sailor hauls crates across a rainy pier under cold morning light"]}`)
			a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
			hub := events.New()
			files, err := media.New(filepath.Join(t.TempDir(), "studio"), s.Store, hub)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(t.Context())
			s.Queue = queue.New(ctx, s.Store, files, hub, map[string]queue.Provider{"image": endless{}})
			t.Cleanup(func() { cancel(); s.Queue.Wait() })
			item := store.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png", Prompt: prompt, Model: "m"}
			if _, err := s.Store.IngestMedia(t.Context(), "fixture", &item); err != nil {
				t.Fatal(err)
			}
			jobs, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Count: 1, Model: "cloud/talker"})
			if err != nil || len(jobs) != 1 {
				t.Fatalf("queued %d jobs: %v", len(jobs), err)
			}
			if asked := said(); len(asked) != asks || strings.Contains(string(jobs[0].Request), "hat ") != (asks == 1) {
				t.Fatalf("queued %s after %q", jobs[0].Request, asked)
			}
		})
	}
}
