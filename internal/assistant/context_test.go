package assistant

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// chatLines are what the Chat plugin says of an item a chat made (domains.Chats.Origin).
var chatLines = []string{
	"Chat direction: Keep to a winter palette. Never show snowmen.",
	"User request in chat: A picture book about a lighthouse keeper's winter. " + strings.Repeat("Every page is hand painted in gouache with soft edges. ", 8) + "The last page is always at dawn.",
	"Turned down in the chat:\n- Maren in a red scarf",
}

// fromChat is a picture a chat made, of which Chat says origin.
func fromChat(t *testing.T, s *Service, a accounts.Account, origin func() []string) items.Media {
	t.Helper()
	ctx := t.Context()
	var made int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','m','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,origin,origin_ref)
			VALUES (?,'image','x',1,1,0,'image/png','Maren trims the lamp','m',0,?,'chat','c') RETURNING id`, a.ID, job).Scan(&made)
	}); err != nil {
		t.Fatal(err)
	}
	s.Core = domains.New(domains.Offers{Chats: domainstest.Chats{Traces: func(_, _ items.Media) []string { return origin() }}})
	item, err := s.Store.Items.Media(ctx, a.ID, made)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

func TestEveryWriterReadsTheWholeContext(t *testing.T) {
	t.Parallel()
	for name, write := range map[string]func(*Service, accounts.Account, items.Media) error{
		"next steps": func(s *Service, a accounts.Account, item items.Media) error {
			_, err := s.writeNextSteps(t.Context(), a, item, savedKey{account: a.ID, media: item.ID, mode: rewriting.ActionRecreate}, 0, "", true)
			return err
		},
		"animate": func(s *Service, a accounts.Account, item items.Media) error {
			ctx, brief := s.openOn(t.Context(), a, animateBrief{writerModel: "cloud/talker"}, item)
			_, err := s.writeMotion(ctx, a, brief)
			return err
		},
		"change": func(s *Service, a accounts.Account, item items.Media) error {
			_, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", MediaID: item.ID, Prompt: item.Prompt, Change: "at dusk"}, nil, capability.Set{Kind: "image"})
			return err
		},
		"change in the composer": func(s *Service, a accounts.Account, item items.Media) error {
			_, err := s.askChange(t.Context(), a, Input{Model: "cloud/talker", SourceID: item.ID, Prompt: item.Prompt, Change: "at dusk"}, nil, capability.Set{Kind: "image"})
			return err
		},
		"more like this": func(s *Service, a accounts.Account, item items.Media) error {
			a.Access.Features["promptAssistant"] = true
			queueing(t, s)
			_, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Model: "cloud/talker"})
			return err
		},
		"LoRAs": func(s *Service, a accounts.Account, item items.Media) error {
			offerLoRA(t, s)
			a.Access.Features["loras"] = true
			input := Input{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: item.Prompt, SourceID: item.ID}
			input.Context = s.sourceContext(t.Context(), a.ID, input)
			_, err := s.suggestLoRAs(t.Context(), a, input)
			return err
		},
		"vary": func(s *Service, a accounts.Account, item items.Media) error {
			_, err := s.vary(t.Context(), a, Input{Model: "cloud/talker", Prompt: item.Prompt, Context: s.sourceContext(t.Context(), a.ID, Input{ReferenceIDs: []int64{item.ID}})}, nil, capability.Set{Kind: "image"}, nil)
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := replying(t, "{}", "{}", "{}", "{}")
			item := fromChat(t, s, a, func() []string { return chatLines })
			s.Assistant = &choosing.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
				*asked = append(*asked, messages)
				return "{}", nil
			}}
			// The reply is of no use to most of them: what they were given is what matters.
			err := write(s, a, item)
			if len(*asked) == 0 {
				t.Fatalf("no model was asked: %v", err)
			}
			given := ""
			for _, m := range (*asked)[0] {
				given += m.Content + "\n"
			}
			for _, want := range chatLines {
				if !strings.Contains(given, want) {
					t.Errorf("the writer wasn't given %q", want)
				}
			}

		})
	}
}

func TestSavedIdeasFollowTheirContext(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	title, reply, direction := "Talk", "Queued a harbour.", "Winter."
	item := fromChat(t, s, a, func() []string {
		return []string{ChatTitled + title, "Chat direction: " + direction, ChatReply + reply}
	})
	sum := func() uint64 { return steadyContext(s.ItemContext(t.Context(), a.ID, item)) }
	key := savedKey{account: a.ID, media: item.ID}
	s.saved.put(key, Draft{Steps: []NextStep{{Label: "Dusk"}}}, s.saved.restart(key), sum())
	title, reply = "The Keeper", "Queued a lantern."
	if _, ok := s.saved.current(key, sum); !ok {
		t.Error("naming the chat or a new reply wrote its pictures' ideas again")
	}
	direction = "Summer now."
	if _, ok := s.saved.current(key, sum); ok {
		t.Error("ideas from the chat's old direction were kept")
	}
}

func TestTheirOwnDirectionFollowsAnItemsContext(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	item := fromChat(t, s, a, func() []string { return chatLines })
	got := s.sourceContext(t.Context(), a.ID, Input{MediaID: item.ID, Context: "Keep it lively."})
	if origin, own := strings.Index(got, chatLines[0]), strings.Index(got, "Keep it lively."); origin < 0 || own < origin {
		t.Errorf("want the chat's direction, then the person's:\n%s", got)
	}
}

// Every menu of an item starts alike, so a provider's cache holds that part from one to the next.
func TestMenusShareTheirStart(t *testing.T) {
	t.Parallel()
	item := items.Media{Kind: "image", Model: "m", Caption: "a keeper"}
	start := nextStepsInstruction(item, rewriting.ActionEdit, nil, true, "Source chat: Talk")
	end := strings.Index(start, "Source chat: Talk") + len("Source chat: Talk")
	for _, other := range []string{
		nextStepsInstruction(item, rewriting.ActionRecreate, nil, true, "Source chat: Talk"),
		nextStepsInstruction(item, rewriting.ActionAnimate, &motionAsk{seconds: 5}, true, "Source chat: Talk"),
	} {
		if !strings.HasPrefix(other, start[:end]) {
			t.Errorf("a menu starts differently:\n%s", other)
		}
	}
}
