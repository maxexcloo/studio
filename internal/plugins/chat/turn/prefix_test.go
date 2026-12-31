package turn

import (
	"context"
	"database/sql"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A later turn sends what the last one did up to that turn's own message, so prompt caches hit
// although the queue and gallery changed between them.
func TestChatTurnsShareTheirPrefix(t *testing.T) {
	t.Parallel()
	asked := make(chan []radiance.ChatMessage, 16)
	turns := make(chan plugin.ChatTurn, 16)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if strings.HasPrefix(messages[0].Content, "You are the Studio assistant.") {
			asked <- slices.Clone(messages)
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	made := func(title string) {
		t.Helper()
		if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
			_, err := tx.Exec(`INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,title)
				VALUES (?1,'image',?2,1,1,0,'image/png','','',0,?2)`, a.ID, title)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	made("Gum Trees")
	say(t, s, a, turns, "Hello")
	first := <-asked
	made("Lighthouses")
	say(t, s, a, turns, "And now?")
	second := <-asked
	if len(first) != 2 || len(second) != 4 || first[0].Content != second[0].Content || second[1].Content != "Hello" {
		t.Fatalf("the turns share no prefix: %+v then %+v", first, second)
	}
	if last := second[3].Content; last != "And now?" {
		t.Fatalf("the latest message says more than the person did, such as the day or recent work, which the model copies: %q", last)
	}
}

// Two replies in one chat are given different words of what the person likes, beside the latest
// message, under one system prompt that keeps their rules.
func TestChatDrawsLikedWordsForEachReply(t *testing.T) {
	t.Parallel()
	asked := make(chan []radiance.ChatMessage, 4)
	turns := make(chan plugin.ChatTurn, 16)
	s, a := testChat(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		if strings.HasPrefix(messages[0].Content, "You are the Studio assistant.") {
			asked <- slices.Clone(messages)
		}
		return radiance.ChatMessage{Role: "assistant", Content: "Sure."}, nil
	}, func(kind string, value any) {
		if kind == "chat.turn" {
			turns <- value.(plugin.ChatTurn)
		}
	})
	steering := taste.Steering{On: true}
	steering.Likes.Text = "Quiet pictures"
	for i := range 60 {
		steering.Likes.Refs = append(steering.Likes.Refs, taste.Ref{Kind: "words", ID: fmt.Sprintf("liked%02d", i)})
	}
	steering.Always.Refs = []taste.Ref{{Kind: "words", ID: "linen", Always: true}}
	steering.Never.Refs = []taste.Ref{{Kind: "words", ID: "hats", Never: true}}
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: steering}})
	say(t, s, a, turns, "Hello")
	first := <-asked
	say(t, s, a, turns, "And now?")
	second := <-asked
	if first[0].Content != second[0].Content {
		t.Error("the system prompt changed between replies")
	}
	for _, want := range []string{"Quiet pictures", "linen", "hats"} {
		if !strings.Contains(first[0].Content, want) {
			t.Errorf("the system prompt lacks %q", want)
		}
	}
	if regexp.MustCompile(`liked\d\d`).MatchString(first[0].Content) {
		t.Error("the system prompt holds liked words")
	}
	if last := second[len(second)-1].Content; !strings.HasPrefix(last, "And now?\n\nFrom Studio, not the person:") {
		t.Errorf("Studio's note doesn't follow the person's words: %q", last)
	}
	words := func(messages []radiance.ChatMessage) []string {
		return regexp.MustCompile(`liked\d\d`).FindAllString(messages[len(messages)-1].Content, -1)
	}
	if one, two := words(first), words(second); len(one) != assistant.SampledTaste || len(two) != assistant.SampledTaste || slices.Equal(one, two) {
		t.Errorf("the replies were given %q then %q", one, two)
	}
}
