package chat

import (
	"context"
	"database/sql"
	"fmt"
	"math/rand/v2"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// longBrief is past what context once kept of each request.
var longBrief = "A picture book about a lighthouse keeper's winter. " + strings.Repeat("Every page is hand painted in gouache with soft edges. ", 8) + "The last page is always at dawn."

// storied fills the chat "c" with a long brief, a character and a change of mind, and returns the
// picture its second request made. The person asks for a harbour after it.
func storied(t *testing.T, s *service, a store.Account) store.Media {
	t.Helper()
	ctx := t.Context()
	var made int64
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET instructions=? WHERE id='c'`, strings.Repeat("Keep to a winter palette. ", 20)+"Never show snowmen."); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO characters(id,account_id,name,appearance) VALUES (1,?,'Maren','a tall keeper with a grey braid and a yellow oilskin coat')`, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO chat_characters(conversation_id,character_id) VALUES ('c',1)`); err != nil {
			return err
		}
		var job int64
		if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at)
			VALUES (?,'image','m','{}','done',0,0) RETURNING id`, a.ID).Scan(&job); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,job_id,origin,origin_ref)
			VALUES (?,'image','x',1,1,0,'image/png','Maren trims the lamp','m',0,?,'chat','c') RETURNING id`, a.ID, job).Scan(&made); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,origin_ref,verdict)
			VALUES (?,'image','y',1,1,0,'image/png','Maren in a red scarf','m',0,'chat','c','hide')`, a.ID); err != nil {
			return err
		}
		for _, turn := range [][]radiance.ChatMessage{
			{{Role: "user", Content: longBrief}, {Role: "assistant", Content: "A lovely idea."}},
			{{Role: "user", Content: "Actually no scarf, give Maren a lantern"}, {Role: "assistant"},
				{Role: "tool", Content: fmt.Sprintf(`{"jobs":[{"id":%d,"status":"queued"}]}`, job)}, {Role: "assistant", Content: "Maren has her lantern."}},
			{{Role: "user", Content: "Next a harbour"}, {Role: "assistant", Content: "Queued a harbour."}},
		} {
			for _, m := range turn {
				if _, err := appendMessages(ctx, tx, Conversation{ID: "c", Turn: turn[0].Content}, Message{ChatMessage: m}); err != nil {
					return err
				}
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	s.Chats = &plugin.Chats{Origin: s.chatOrigin}
	item, err := s.Store.Media(ctx, a.ID, made)
	if err != nil {
		t.Fatal(err)
	}
	return item
}

var storiedParts = []string{longBrief, "Never show snowmen.", "a tall keeper with a grey braid", "no scarf, give Maren a lantern", "Maren in a red scarf"}

func TestEveryWriterReadsTheWholeContext(t *testing.T) {
	t.Parallel()
	for name, write := range map[string]func(*service, store.Account, store.Media) error{
		"next steps": func(s *service, a store.Account, item store.Media) error {
			_, err := s.writeNextSteps(t.Context(), a, item, savedKey{account: a.ID, media: item.ID, mode: actionRecreate}, 0, "", true)
			return err
		},
		"animate": func(s *service, a store.Account, item store.Media) error {
			_, err := s.writeMotion(t.Context(), a, animateBrief{writerModel: "cloud/talker"}, item)
			return err
		},
		"change": func(s *service, a store.Account, item store.Media) error {
			_, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", MediaID: item.ID, Prompt: item.Prompt, Change: "at dusk"}, nil, queue.Capabilities{Kind: "image"})
			return err
		},
		"change in the composer": func(s *service, a store.Account, item store.Media) error {
			_, err := s.askChange(t.Context(), a, assistantInput{Model: "cloud/talker", SourceID: item.ID, Prompt: item.Prompt, Change: "at dusk"}, nil, queue.Capabilities{Kind: "image"})
			return err
		},
		"more like this": func(s *service, a store.Account, item store.Media) error {
			a.Access.Features["promptAssistant"] = true
			_, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Model: "cloud/talker"})
			return err
		},
		"LoRAs": func(s *service, a store.Account, item store.Media) error {
			offerLoRA(t, s)
			a.Access.Features["loras"] = true
			input := assistantInput{Model: "cloud/talker", GenerationModel: radiancefake.ImageModel, Prompt: item.Prompt, SourceID: item.ID}
			input.Context = s.sourceContext(t.Context(), a.ID, input)
			_, err := s.suggestLoRAs(t.Context(), a, input)
			return err
		},
		"vary": func(s *service, a store.Account, item store.Media) error {
			_, err := s.vary(t.Context(), a, assistantInput{Model: "cloud/talker", Prompt: item.Prompt, Context: s.sourceContext(t.Context(), a.ID, assistantInput{ReferenceIDs: []int64{item.ID}})}, queue.Capabilities{Kind: "image"})
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, asked := replying(t, "{}", "{}", "{}", "{}")
			item := storied(t, s, a)
			s.Assistant = &radiance.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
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
			for _, want := range storiedParts {
				if !strings.Contains(given, want) {
					t.Errorf("the writer wasn't given %q", want)
				}
			}
			if strings.Contains(given, "Next a harbour") {
				t.Error("the writer was given a request made after the picture")
			}
		})
	}
}

func TestItemContextFollowsAnItemToItsFirst(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	item := storied(t, s, a)
	parent := item.ID
	for range 6 {
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,parent_id)
				VALUES (?,'image','z',1,1,0,'image/png','p','m',0,?) RETURNING id`, a.ID, parent).Scan(&parent)
		}); err != nil {
			t.Fatal(err)
		}
	}
	last, err := s.Store.Media(t.Context(), a.ID, parent)
	if err != nil {
		t.Fatal(err)
	}
	if got := s.ItemContext(t.Context(), a.ID, last); !strings.Contains(got, longBrief) {
		t.Errorf("a picture made from another lost its first one's chat:\n%s", got)
	}
	// An item shared with another account keeps its origin, but not what that chat says.
	if got := s.ItemContext(t.Context(), a.ID+1, item); got != "" {
		t.Errorf("another account's chat was read:\n%s", got)
	}
}

func TestSuggestedMessagesKnowTheChat(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	storied(t, s, a)
	var given string
	s.Assistant = &radiance.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
		given = messages[len(messages)-1].Content
		return `{"next":["Make it stormy","Animate it"]}`, nil
	}}
	c, err := s.lookup(t.Context(), a.ID, "c")
	if err != nil {
		t.Fatal(err)
	}
	s.offerNext(t.Context(), a, c, "Queued a harbour.")
	for _, want := range append([]string{"Next a harbour"}, storiedParts...) {
		if !strings.Contains(given, want) {
			t.Errorf("suggested messages weren't given %q:\n%s", want, given)
		}
	}
	// A turn that a later one has replaced asks for none.
	given, c.Turn = "", "earlier"
	if s.offerNext(t.Context(), a, c, "Queued a harbour."); given != "" {
		t.Errorf("a replaced turn asked for messages with %q", given)
	}
}

func TestLongChatsDropTheOldestRequestsWhole(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	var ids []int64
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		for i := range 30 {
			saved, err := appendMessages(t.Context(), tx, Conversation{ID: "c", Turn: fmt.Sprint(i)},
				Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: fmt.Sprintf("Request %d. %s End %d.", i, strings.Repeat("word ", 80), i)}})
			if err != nil {
				return err
			}
			ids = append(ids, saved[0].ID)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	read := func() string {
		parts, err := s.chatContext(t.Context(), a.ID, "c", 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join(parts, "\n")
	}
	whole := func(got string, i int) bool {
		starts, ends := strings.Contains(got, fmt.Sprintf("Request %d. ", i)), strings.Contains(got, fmt.Sprintf(" End %d.", i))
		if starts != ends {
			t.Errorf("request %d was cut short", i)
		}
		return starts
	}
	got := read()
	if !whole(got, 0) || whole(got, 1) || !whole(got, 29) {
		t.Errorf("want the opening and latest requests without those after the opening:\n%s", got)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `UPDATE chat_conversations SET summary='They settled on gouache.',summary_to=? WHERE id='c'`, ids[25])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got = read(); !strings.Contains(got, "They settled on gouache.") || whole(got, 24) || !whole(got, 25) {
		t.Errorf("want the summary, then the requests it doesn't cover:\n%s", got)
	}
}

func TestSavedIdeasFollowTheirContext(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	item := storied(t, s, a)
	sum := func() uint64 { return steadyContext(s.ItemContext(t.Context(), a.ID, item)) }
	key := savedKey{account: a.ID, media: item.ID}
	s.saved.put(key, assistantDraft{Steps: []nextStep{{Label: "Dusk"}}}, s.saved.bump(key), sum())
	change := func(query string) {
		t.Helper()
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error { _, err := tx.ExecContext(t.Context(), query); return err }); err != nil {
			t.Fatal(err)
		}
	}
	change(`UPDATE chat_conversations SET title='The Keeper' WHERE id='c'`)
	if _, ok := s.saved.current(key, sum); !ok {
		t.Error("naming the chat wrote its pictures' ideas again")
	}
	change(`UPDATE chat_conversations SET instructions='Summer now.' WHERE id='c'`)
	if _, ok := s.saved.current(key, sum); ok {
		t.Error("ideas from the chat's old direction were kept")
	}
}

// Every menu of an item starts alike, so a provider's cache holds that part from one to the next.
func TestMenusShareTheirStart(t *testing.T) {
	t.Parallel()
	item := store.Media{Kind: "image", Model: "m", Caption: "a keeper"}
	start := nextStepsInstruction(item, actionEdit, nil, true, "Source chat: Talk")
	end := strings.Index(start, "Source chat: Talk") + len("Source chat: Talk")
	for _, other := range []string{
		nextStepsInstruction(item, actionRecreate, nil, true, "Source chat: Talk"),
		nextStepsInstruction(item, actionAnimate, newMotionAsk(rand.New(rand.NewPCG(1, 1)), nil, 5, true), true, "Source chat: Talk"),
	} {
		if !strings.HasPrefix(other, start[:end]) {
			t.Errorf("a menu starts differently:\n%s", other)
		}
	}
}

// offerLoRA connects s to a fake Radiance and gives its adapter a reviewed Library record.
func offerLoRA(t *testing.T, s *service) {
	t.Helper()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	s.Radiance = radiance.New(upstream.URL, "key")
	if err := library.Migrate(t.Context(), s.Store); err != nil {
		t.Fatal(err)
	}
	if err := library.Import(t.Context(), s.Store, []library.Entry{
		{Kind: "loras", ID: radiancefake.Adapter, Name: "Soft Glow", Data: []byte(`{}`)},
	}); err != nil {
		t.Fatal(err)
	}
	// An imported record waits for review, and only reviewed LoRAs are suggested.
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "UPDATE library_items SET reviewed_at=1")
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
