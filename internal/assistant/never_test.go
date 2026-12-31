package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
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

// Every writer whose words end up in a picture, a clip or who is in one is told what Taste never includes, and
// asked again where its reply names it. TestNeverCoversWhatStudioWrites and TestIdeasKeepToNever say whose words
// stand. A new writer belongs here, unless it says what a picture already shows or what to keep out of one.
func TestEveryWriterKeepsToNever(t *testing.T) {
	t.Parallel()
	const (
		hatted, plain = "a sailor in a wide hat at dusk", "a sailor at dusk"
		sections      = "integrated_multimodal_description: [Shot 1] A sailor waves.\n\noverall_soundscape: Waves.\n\nnon_diegetic_music: N/A"
	)
	assist := func(input Input) func(*testing.T, *Service, accounts.Account) (string, error) {
		return func(t *testing.T, s *Service, a accounts.Account) (string, error) {
			input.Model = "cloud/talker"
			draft, err := s.Assist(t.Context(), a, input)
			said, _ := json.Marshal([]any{draft, draft.together})
			return string(said), err
		}
	}
	clip := func(params map[string]json.RawMessage) func(*testing.T, *Service, accounts.Account) (string, error) {
		return func(t *testing.T, s *Service, a accounts.Account) (string, error) {
			job := jobs.Job{Kind: "video", Model: radiancefake.VideoModel}
			err := s.expand(t.Context(), a, &job, params)
			said, _ := json.Marshal(params)
			return string(said), err
		}
	}
	long := map[string]json.RawMessage{"prompt": json.RawMessage(`"a sailor waves"`)}
	jobrequest.SetClipParts(long, []jobrequest.ClipPart{{Seconds: 8}})
	moved, _ := json.Marshal(sections)
	const text, prompt = `{"text":"%s"}`, `{"prompt":"%s"}`
	for name, c := range map[string]struct {
		reply string
		write func(*testing.T, *Service, accounts.Account) (string, error)
	}{
		"rewrite":                    {text, assist(Input{Action: "rewrite", Prompt: "a sailor"})},
		"fix":                        {text, assist(Input{Action: "fix", Prompt: "a sailor", Issue: "too dark"})},
		"a project's brief":          {text, assist(Input{Action: "brief", Prompt: "sailors"})},
		"a project's style":          {text, assist(Input{Action: "style", Prompt: "sailors"})},
		"suggested changes":          {`{"steps":[{"label":"Dusk","request":"%s"}]}`, assist(Input{Action: "suggest", Prompt: "a sailor"})},
		"a character":                {`{"name":"Mara","appearance":"%s"}`, assist(Input{Action: "character", Prompt: "a sailor"})},
		"several prompts":            {`{"prompts":[{"text":"%s"}]}`, assist(Input{Action: "rewrite", Prompt: "a sailor", together: []string{"a sailor"}})},
		"a clip put in another form": {prompt, clip(map[string]json.RawMessage{"prompt": moved})},
		"a long clip's part":         {prompt, clip(long)},
		"a shot's prompt":            {`{"title":"Out","shots":[{"prompt":"%s","camera":"wide","seconds":5}]}`, shots},
		"a shot's camera":            {`{"title":"Out","shots":[{"prompt":"A sailor waves.","camera":"%s","seconds":5}]}`, shots},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := replying(t, fmt.Sprintf(c.reply, hatted), fmt.Sprintf(c.reply, plain))
			s.Enabled, s.Core = func(id string) bool { return id == "taste" }, noHats
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			s.Radiance = radiance.New(upstream.URL, "")
			a.Access.AllModels, a.Access.Features["promptAssistant"] = true, true
			got, err := c.write(t, s, a)
			if err != nil || !strings.Contains(got, plain) || strings.Contains(got, "wide hat") {
				t.Fatalf("wrote %q: %v", got, err)
			}
			again := (*asked)[len(*asked)-1]
			if !strings.Contains(again[0].Content+again[1].Content, taste.NeverLead+"hats") {
				t.Errorf("the writer wasn't told: %+v", again[:2])
			}
			if len(again) < 4 {
				t.Errorf("the writer wasn't asked again: %+v", again)
			}
		})
	}
}

func shots(t *testing.T, s *Service, a accounts.Account) (string, error) {
	if err := s.Store.Settings.SaveWork(t.Context(), a, settings.WorkDefaults{TextModel: "cloud/talker"}, nil); err != nil {
		return "", err
	}
	list, err := s.writeShots(t.Context(), a, domains.ShotBrief{Brief: "A sailor leaves", Count: 1, ImageModel: radiancefake.ImageModel, VideoModel: radiancefake.VideoModel})
	said, _ := json.Marshal(list)
	return string(said), err
}

// What Pick for Me chooses counts as the person's own words, so it never chooses what Taste rules out.
func TestPickForMeOffersNothingNever(t *testing.T) {
	t.Parallel()
	s, a, asked := neverHats(t)
	choice := templates.Choice{Asks: "Choose.", Among: []templates.Template{{Name: "Millinery", Instruction: "Give them a wide hat."}, {Name: "Dusk", Instruction: "Set it at dusk."}}}
	if picked, err := s.pick(t.Context(), a, "cloud/talker", choice, items.Media{Prompt: "a sailor"}, "", nil); err != nil || picked.Name != "Dusk" || len(asked()) != 0 {
		t.Errorf("picked %q: %v", picked.Name, err)
	}
	s, a, _ = neverHats(t, `{"choice":"Millinery"}`)
	if picked, err := s.pick(t.Context(), a, "cloud/talker", choice, items.Media{Prompt: "a sailor in a hat"}, "", nil); err != nil || picked.Name != "Millinery" {
		t.Errorf("a picture that has one picked %q: %v", picked.Name, err)
	}
}

// Chat's own words for a clip are held to Never, in its instruction as in its prompt, but for what the picture's
// prompt has already. The person's own never are.
func TestAnAssistantsMotionKeepsToNever(t *testing.T) {
	t.Parallel()
	s, a, _ := neverHats(t)
	s.Core = domains.New(domains.Offers{Taste: brokenHats{}})
	chat := jobrequest.WithOrigin(t.Context(), provenance.Origin{Kind: "chat"}, "")
	bare, hatted := []items.Media{{Prompt: "a sailor"}}, []items.Media{{Prompt: "a sailor in a hat"}}
	if err := s.wantedMotion(chat, a, bare, "They put on a hat"); err == nil {
		t.Error("an assistant's Never word ran")
	}
	for name, err := range map[string]error{
		"what the picture has":  s.wantedMotion(chat, a, hatted, "They tip the hat"),
		"the person's own word": s.wantedMotion(t.Context(), a, bare, "They put on a hat"),
	} {
		if err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

type brokenHats struct{ domainstest.Taste }

func (brokenHats) Broken(_ context.Context, _ int64, text string) (never, missing []string, err error) {
	if taste.Names(text, "hats") {
		never = []string{"hats"}
	}
	return never, nil, nil
}
