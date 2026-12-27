package chat

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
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
	if last := second[3].Content; !strings.HasPrefix(last, "And now?"+liveNote) || !strings.Contains(last, "Lighthouses; Gum Trees") {
		t.Fatalf("the latest message lacks what changed: %q", last)
	}
	// Each reply draws choices of its own, beside the latest message alone.
	const drawn = "Choices drawn for this reply"
	_, one, _ := strings.Cut(first[1].Content, drawn)
	_, two, _ := strings.Cut(second[3].Content, drawn)
	one, _, _ = strings.Cut(one, "\nSubjects")
	two, _, _ = strings.Cut(two, "\nSubjects")
	if one == "" || two == "" || one == two || strings.Contains(second[0].Content, drawn) {
		t.Fatalf("the replies should each draw their own choices: %q then %q", one, two)
	}
	if !strings.Contains(one, "; activity: ") || !strings.Contains(one, "A place or activity they asked for or set earlier always wins over a drawn one") {
		t.Fatalf("each line should draw a place and activity that give way to the person's own: %q", one)
	}
}
