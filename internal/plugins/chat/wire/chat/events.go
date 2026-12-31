package wire

type ThreadMessage struct {
	ConversationID string  `json:"conversationId"`
	Message        Message `json:"message"`
}

type DeletedMessages struct {
	ConversationID string  `json:"conversationId"`
	IDs            []int64 `json:"ids"`
}

// RemovedAfter says a thread drops every message after one, as another branch takes their place.
type RemovedAfter struct {
	After          int64  `json:"after"`
	ConversationID string `json:"conversationId"`
}

// DroppedDraft says a reply is being written again, so what it had streamed no longer counts.
type DroppedDraft struct {
	ConversationID string `json:"conversationId"`
}

// ClearedUnsent is a conversation whose unsent message was sent or cleared.
type ClearedUnsent struct {
	ConversationID string `json:"conversationId"`
}

type StreamedText struct {
	ConversationID string `json:"conversationId"`
	Turn           string `json:"turn"`
	Text           string `json:"text"`
}

// Draft is the text and reasoning a turn's reply has streamed so far.
type Draft struct {
	Turn     string `json:"turn"`
	Text     string `json:"text"`
	Thinking string `json:"thinking"`
}

type ConversationRead struct {
	ConversationID string `json:"conversationId"`
	Read
}
