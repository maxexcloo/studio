package turn

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest/story"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/plugins/chat/origin"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// newService makes Chat's parts and the turns that draw on them.
func newService(a *assistant.Service) *Service {
	f := files.New(a)
	c := conversations.New(a, f)
	k, w := calls.New(a, c), writer.New(a, c)
	return New(a, Parts{Files: f, Conversations: c, Calls: k, Origin: origin.New(a, c, f), Writer: w, Briefing: briefing.New(a),
		Answering: answering.New(a, c), Runner: runner.New(a, c, k, w)})
}

// replying is a chat service as chattest.Replying makes one.
func replying(t *testing.T, replies ...string) (*Service, accounts.Account, *[][]radiance.ChatMessage) {
	shared, a, asked := chattest.Replying(t, replies...)
	s := newService(shared)
	t.Cleanup(s.wait)
	return s, a, asked
}

func TestTitlesAreWrittenInAustralianEnglishOnly(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	var titleSystem string
	s.Assistant = &choosing.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
		titleSystem = messages[0].Content
		return `{"title":"Harbour Sunset"}`, nil
	}}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := conversations.AppendMessages(t.Context(), tx, wire.Conversation{ID: "c", Turn: "t"}, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: "Harbour sunset"}})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s.title(t.Context(), a, wire.Conversation{ID: "c", Model: "cloud/talker"}, "Queued it.")
	if strings.Contains(titleSystem, prompts.AmericanEnglish) {
		t.Fatalf("title system prompt contradicted Australian English with American English: %s", titleSystem)
	}
}

func TestSuggestedMessagesKnowTheChat(t *testing.T) {
	t.Parallel()
	s, a, _ := replying(t)
	story.Fill(t, s.Store, a)
	s.Core = domains.New(domains.Offers{Chats: s.origin})
	var given string
	s.Assistant = &choosing.Assistant{Model: "cloud/writer", CloudChat: func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
		given = messages[len(messages)-1].Content
		return `{"next":["Make it stormy","Animate it"]}`, nil
	}}
	c, err := s.conversations.Lookup(t.Context(), a.ID, "c")
	if err != nil {
		t.Fatal(err)
	}
	s.offerNext(t.Context(), a, c, "Queued a harbour.")
	for _, want := range append([]string{"Next a harbour"}, story.Parts...) {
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
