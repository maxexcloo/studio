package plugin

import (
	"context"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store"
)

const (
	// contextLead opens an item's context, which guides its writer and never takes over.
	contextLead = "Where it came from: a guide to who, where and in what mood. What is asked for now decides what happens; where the item itself has moved on from this, follow the item, and keep out what was turned down."
	// contextOrigins bounds the chats, projects and trails an item's line is read from.
	contextOrigins = 3
	// contextLine bounds how far back an item's line is followed.
	contextLine = 50
	// ledRunes is how much one request says before it holds a direction of its own (ChatLed).
	ledRunes = 200
)

// Labels of the lines of an item's context that hold what the person said in its chat, on the way
// to it and after it was made.
const (
	ChatAsked    = "User request in chat: "
	ChatFollowed = "Said in the chat after it was made, about it or what comes next: "
)

// ChatLed reports whether an item's context holds enough of a chat to say what happens next:
// anything said after the item was made, several requests on the way to it or a long one.
func ChatLed(context string) bool {
	asked, length := 0, 0
	for line := range strings.Lines(context) {
		if strings.HasPrefix(line, ChatFollowed) {
			return true
		}
		if text, ok := strings.CutPrefix(line, ChatAsked); ok {
			asked, length = asked+1, length+utf8.RuneCountInString(text)
		}
	}
	return asked > 1 || length >= ledRunes
}

// ItemContext is what an item's writers are told of where it came from: its set and notes, and the
// chat, Dream project or Iterate trail it and the items it was made from came from, nearest first
// and back to the first of them. It is "" for an item that came from none.
func (s Services) ItemContext(ctx context.Context, account int64, item store.Media) string {
	var parts []string
	add := func(lines ...string) {
		for _, line := range lines {
			if line = strings.TrimSpace(line); line != "" && !slices.Contains(parts, line) {
				parts = append(parts, line)
			}
		}
	}
	labelled := func(label, text string) string {
		if text = strings.TrimSpace(text); text == "" {
			return ""
		}
		return label + ": " + text
	}
	var title, notes string
	var origins []store.Media
	last := item
	for range contextLine {
		if title == "" {
			title = labelled("Series / set", last.SetTitle)
		}
		if notes == "" {
			notes = labelled("Set notes", last.SetNotes)
		}
		if last.OriginRef != "" && len(origins) < contextOrigins && !slices.ContainsFunc(origins, func(m store.Media) bool { return m.Origin == last.Origin && m.OriginRef == last.OriginRef }) {
			origins = append(origins, last)
		}
		if last.ParentID == nil || *last.ParentID < 1 {
			break
		}
		parent, err := s.Store.Media(ctx, account, *last.ParentID)
		if err != nil {
			break
		}
		last = parent
	}
	if len(origins) == 0 {
		origins = []store.Media{last}
	}
	add(title, notes, labelled("Item notes", item.Notes))
	for _, origin := range origins {
		if s.Dream != nil && s.Dream.Origin != nil {
			add(s.Dream.Origin(ctx, account, item, origin)...)
		}
		if s.Chats != nil && s.Chats.Origin != nil {
			add(s.Chats.Origin(ctx, account, item, origin)...)
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return contextLead + "\n" + strings.Join(parts, "\n")
}
