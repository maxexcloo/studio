package conversations

import (
	"github.com/maxexcloo/studio/internal/events"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

var (
	ConversationChanged = events.Of[wire.Conversation]("chat.conversation.changed")
	DraftDropped        = events.Of[wire.DroppedDraft]("chat.draft.dropped")
	MessageSaved        = events.Of[wire.ThreadMessage]("chat.message")
	MessagesDeleted     = events.Of[wire.DeletedMessages]("chat.messages.deleted")
	MessagesRemoved     = events.Of[wire.RemovedAfter]("chat.messages.removed")
	ReplyStreamed       = events.Of[wire.StreamedText]("chat.delta")
	ThinkingStreamed    = events.Of[wire.StreamedText]("chat.thinking")
	UnsentCleared       = events.Of[wire.ClearedUnsent]("chat.unsent.cleared")
)
