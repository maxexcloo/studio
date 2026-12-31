package writer

import (
	"strings"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

func TestASummaryTellsWhatCameSinceTheLast(t *testing.T) {
	t.Parallel()
	said := func(id int64, role, words string) wire.Message {
		return wire.Message{ID: id, ChatMessage: radiance.ChatMessage{Role: role, Content: words}}
	}
	records := []wire.Message{said(1, "user", "Herons"), said(2, "assistant", "Sure."), said(3, "user", "In red"), said(4, "tool", "{}")}
	if got := told(records, 3); got != "User: In red\n" {
		t.Errorf("told %q", got)
	}
	if got := newest("é"+strings.Repeat("a", 4), 5); got != "aaaa" {
		t.Errorf("the newest reads %q", got)
	}
}
