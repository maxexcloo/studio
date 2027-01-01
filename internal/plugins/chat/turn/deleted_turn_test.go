package turn

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// readingChat is testChat on a model that reads pictures and PDFs, whose replies are answered in turn.
func readingChat(t *testing.T, replies ...error) (*Service, accounts.Account, chan plugin.ChatTurn, *[]wire.Conversation) {
	t.Helper()
	turns, changed := make(chan plugin.ChatTurn, 16), &[]wire.Conversation{}
	s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		err := replies[0]
		replies = replies[1:]
		return radiance.ChatMessage{Role: "assistant", Content: "Answered."}, err
	}, func(_ string, value any) {
		switch v := value.(type) {
		case plugin.ChatTurn:
			turns <- v
		case wire.Conversation:
			*changed = append(*changed, v)
		}
	})
	model := radiance.Model{ID: "cloud/talker"}
	model.Capabilities.Chat, model.Capabilities.ImageInput, model.Capabilities.Documents = true, true, true
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) { return []radiance.Model{model}, nil }
	return s, a, turns, changed
}

func lastUser(t *testing.T, s *Service, a accounts.Account) int64 {
	t.Helper()
	records, err := s.conversations.Records(t.Context(), a.ID, "c", 0, true)
	if err != nil {
		t.Fatal(err)
	}
	var id int64
	for _, m := range records {
		if m.Role == "user" {
			id = m.ID
		}
	}
	return id
}

var errRefused = &radiance.HTTPError{Status: 400, Message: "refused"}

// Deleting the turn that failed takes its failure along, whether or not anything came before it.
func TestDeletingAFailedTurnClearsItsFailure(t *testing.T) {
	t.Parallel()
	for name, earlier := range map[string]bool{"only message": false, "after an answered one": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			replies := []error{errRefused}
			if earlier {
				replies = []error{nil, errRefused}
			}
			s, a, turns, changed := readingChat(t, replies...)
			if earlier {
				say(t, s, a, turns, "First")
			}
			if turn := say(t, s, a, turns, "Second"); turn.Status != "failed" {
				t.Fatalf("the reply should fail: %+v", turn)
			}
			s.wait()
			if _, err := s.conversations.Remove(t.Context(), a, wire.MessagePath{ConversationPath: wire.ConversationPath{ID: "c"}, MessageID: lastUser(t, s, a)}); err != nil {
				t.Fatal(err)
			}
			if c, err := s.conversations.Lookup(t.Context(), a.ID, "c"); err != nil || c.Status != "idle" || c.Error != "" {
				t.Fatalf("the failure should go with its turn: %+v %v", c, err)
			}
			if last := (*changed)[len(*changed)-1]; last.Status != "idle" {
				t.Fatalf("open threads should hear the failure is gone: %+v", last)
			}
			if _, err := s.Regenerate(t.Context(), a, wire.RegenerateRequest{ConversationPath: wire.ConversationPath{ID: "c"}, Continue: true}); !errors.Is(err, assistant.ErrInput) {
				t.Fatalf("nothing is left to retry: %v", err)
			}
		})
	}
}

// Deleting an earlier turn leaves the failed one after it to retry.
func TestDeletingAnEarlierTurnKeepsTheFailure(t *testing.T) {
	t.Parallel()
	s, a, turns, _ := readingChat(t, nil, errRefused, nil)
	say(t, s, a, turns, "First")
	first := lastUser(t, s, a)
	say(t, s, a, turns, "Second")
	s.wait()
	if _, err := s.conversations.Remove(t.Context(), a, wire.MessagePath{ConversationPath: wire.ConversationPath{ID: "c"}, MessageID: first}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Regenerate(t.Context(), a, wire.RegenerateRequest{ConversationPath: wire.ConversationPath{ID: "c"}, Continue: true}); err != nil {
		t.Fatal(err)
	}
	for turn := range turns {
		if turn.Status == "idle" {
			break
		}
	}
}

// Studio starts over a chat left mid-reply with no messages, which fails and can't be continued
// until something is said.
func TestAChatWithNoMessagesFailsRatherThanResumes(t *testing.T) {
	t.Parallel()
	s, a, turns, _ := readingChat(t, nil)
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`UPDATE chat_conversations SET status='running' WHERE id='c'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s.Resume(t.Context())
	s.wait()
	if c, err := s.conversations.Lookup(t.Context(), a.ID, "c"); err != nil || c.Status != "failed" {
		t.Fatalf("a chat with nothing to answer should fail: %+v %v", c, err)
	}
	if _, err := s.Regenerate(t.Context(), a, wire.RegenerateRequest{ConversationPath: wire.ConversationPath{ID: "c"}, Continue: true}); !errors.Is(err, conversations.ErrNoMessage) {
		t.Fatalf("continuing should be refused: %v", err)
	}
	if turn := say(t, s, a, turns, "Hello"); turn.Status != "idle" {
		t.Fatalf("a new message should still be answered: %+v", turn)
	}
}

// Studio answers requests while it looks for the replies its last stop cut, so a reply begun by then is left to
// run: it is never called ended, nor asked for twice. One that was cut still ends.
func TestResumingLeavesAReplyBegunSinceAlone(t *testing.T) {
	t.Parallel()
	asked, answer := make(chan struct{}, 4), make(chan struct{})
	var ended []string
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if messages[len(messages)-1].Content == "Hello" {
			asked <- struct{}{}
			<-answer
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Answered."}, nil
	}, func(_ string, value any) {
		if turn, ok := value.(plugin.ChatTurn); ok && turn.Status != "running" {
			ended = append(ended, turn.Status)
		}
	})
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,head) SELECT 'cut',account_id,'Cut',model,'running','','t',1,0 FROM chat_conversations WHERE id='c'`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	begun, err := s.begin(t.Context(), a, "c", "", nil, conversations.Saying(wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Hello"}}))
	if err != nil {
		t.Fatal(err)
	}
	<-asked
	s.Resume(t.Context())
	if c, err := s.conversations.Lookup(t.Context(), a.ID, "c"); err != nil || c.Status != "running" || c.Turn != begun.Turn {
		t.Errorf("the reply under way should still run: %+v %v", c, err)
	}
	if c, err := s.conversations.Lookup(t.Context(), a.ID, "cut"); err != nil || c.Status != "failed" {
		t.Errorf("the cut reply should end: %+v %v", c, err)
	}
	close(answer)
	s.wait()
	if len(asked) != 0 || len(ended) != 1 || ended[0] != "idle" {
		t.Errorf("the reply should be asked for once: %d more, ended %v", len(asked), ended)
	}
}
