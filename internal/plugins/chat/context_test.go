package chat

import (
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestFitKeepsTheNewestTurnsThatFit(t *testing.T) {
	message := func(id int64, role string) Message {
		return Message{ID: id, ChatMessage: radiance.ChatMessage{Role: role}}
	}
	turns := []Message{message(1, "user"), message(2, "assistant"), message(3, "user"), message(4, "assistant"), message(5, "user")}
	// Each message counts 4,000 tokens, so a 16,000-token context, a quarter kept for the reply,
	// takes three of them.
	count := func(messages []Message) func(int) (int, error) {
		return func(start int) (int, error) { return 4000 * (len(messages) - start), nil }
	}
	for _, c := range []struct {
		name     string
		messages []Message
		limit    int
		want     int
	}{
		{"an unknown context keeps all", turns, 0, 0},
		{"a large context keeps all", turns, 64000, 0},
		{"the oldest turn goes", turns, 16000, 2},
		{"the newest turn stays though it doesn't fit", turns, 4000, 4},
		{"an unsaved message never starts the context", append(turns[2:4:4], message(0, "user"), message(6, "user")), 12000, 3},
	} {
		if got, err := fit(c.messages, c.limit, count(c.messages)); err != nil || got != c.want {
			t.Errorf("%s: started at %d (%v), want %d", c.name, got, err, c.want)
		}
	}
	tooLong := func(start int) (int, error) {
		if start == 0 {
			return 0, &radiance.HTTPError{Status: 400, Message: "the prompt is longer than the context"}
		}
		return 100, nil
	}
	if got, err := fit(turns, 16000, tooLong); err != nil || got != 2 {
		t.Errorf("a prompt Radiance refuses as too long should not fit: %d %v", got, err)
	}
	failing := func(int) (int, error) { return 0, errors.New("Radiance is out") }
	if _, err := fit(turns, 16000, failing); err == nil {
		t.Error("a failed count should fail the turn")
	}
}
