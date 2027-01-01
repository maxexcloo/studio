// Package wire holds what Chat stores and sends: its conversations and their messages, its events and what
// its routes take. Every type a Chat route or event carries belongs here. The browser names them all after
// the plugin, whichever of its packages a type is in.
package wire

import (
	"github.com/maxexcloo/studio/internal/radiance"
)

// MaxTitle is how many characters a chat's title may have, as many as Studio writes one with (naming.Namer.Chat).
const MaxTitle = 160

// NotFound names the record a call says is missing.
const NotFound = "Chat record not found"

// File is a PDF or text file attached to a message, as the message carries it.
type File struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	MIME string `json:"mime"`
	Size int64  `json:"size"`
}

// Read is a conversation as its account last viewed it on any device: its update time in
// milliseconds and its last message.
type Read struct {
	At      int64 `json:"at"`
	Message int64 `json:"message"`
}

type Conversation struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Model     string `json:"model"`
	Status    string `json:"status"`
	Error     string `json:"error,omitempty"`
	Turn      string `json:"turn,omitempty"`
	UpdatedAt int64  `json:"updatedAt"`
	// ContextFrom is the oldest message the last turn sent its model; any before it fell outside.
	ContextFrom int64 `json:"contextFrom,omitempty"`
	// RoomLeft is the percent of its model's context the whole chat leaves free, 0 once it no longer
	// fits, and nil until a turn has counted it or where the context isn't known.
	RoomLeft *int `json:"roomLeft,omitempty"`
	// Instructions are the person's own, sent to the model before Studio's.
	Instructions string `json:"instructions,omitempty"`
	// Thinking is how hard a reasoning model thinks: off, low, medium or high; empty leaves it to
	// the model.
	Thinking string `json:"thinking,omitempty"`
	// Variety is how far a batch's prompts differ from one another: low or high; empty is between.
	Variety string `json:"variety,omitempty"`
	// Enhance is the Improve Prompt style the chat's prompts are rewritten with before they queue, empty
	// for off, and EnhanceAddOns its own add-ons, unset while it follows the account's Follow Guides
	// (settings.Preferences.ChatAddOns).
	Enhance       string    `json:"enhance,omitempty"`
	EnhanceAddOns *[]string `json:"enhanceAddOns,omitempty"`
	// Temperature and TopP are how freely the preset the chat was set up with has it write, unset for
	// the model's own, and FallbackModel answers where Model fails or refuses.
	Temperature   *float64 `json:"temperature,omitempty"`
	TopP          *float64 `json:"topP,omitempty"`
	FallbackModel string   `json:"fallbackModel,omitempty"`
	// Servers are the outside MCP servers whose tools the chat offers.
	Servers []string `json:"servers,omitempty"`
	// Characters are the saved characters the chat keeps in what it generates, in the order picked.
	Characters []int64 `json:"characters,omitempty"`
	// Next are short messages the person might send after the newest reply, which a new turn clears.
	Next []string `json:"next,omitempty"`
	// Pinned conversations head the list.
	Pinned bool `json:"pinned,omitempty"`
	// Waiting is what a running reply on a local model waits for before its first token, such as
	// loading the model or memory; Studio keeps it only while it lasts.
	Waiting string `json:"waiting,omitempty"`
	// Preview is the start of the newest message or reply with text, and Cover the newest item the
	// chat made, for its row in the list.
	Preview string `json:"preview,omitempty"`
	Cover   int64  `json:"cover,omitempty"`
	// Match is, in a search, the newest message or reply containing the query, of those on show if
	// any do, with the line it appears on; nil when only the title matches.
	Match *Match `json:"match,omitempty"`
	// Unsent is the message the person is writing, read only when the conversation opens.
	Unsent string `json:"unsent,omitempty"`
	// Summary is what the model is told of the messages before the one with ID SummaryTo, on the branch
	// that holds it. It is read only when the conversation opens and told of as it changes.
	Summary   string `json:"summary,omitempty"`
	SummaryTo int64  `json:"summaryTo,omitempty"`
}

// Summary is the gist of a conversation's messages before the one with ID To. Corrected says the
// person has changed it.
type Summary struct {
	Text      string
	To        int64
	Corrected bool
}

// WholeSummary is the gist of all a conversation says, for a new one to carry on from.
type WholeSummary struct {
	Summary string `json:"summary"`
}

type Message struct {
	ID   int64  `json:"id"`
	Turn string `json:"turn"`
	radiance.ChatMessage
	// Images are the media IDs of the images a user message carries.
	Images []int64 `json:"images,omitempty"`
	// Files are the PDFs and text files a user message attaches.
	Files []File `json:"files,omitempty"`
	Stats *Stats `json:"stats,omitempty"`
	// Writers are the text models that wrote the prompts of a tool result's call.
	Writers []string `json:"writers,omitempty"`
	// TimeZone is the browser's a user message was sent from.
	TimeZone string `json:"timeZone,omitempty"`
	// Queue is "next" for a message waiting for the running turn to end and "steer" for one waiting
	// for its next step; it is empty once the message is sent.
	Queue string `json:"queue,omitempty"`
	// Versions place a sent message among its siblings, the other edits of a message or other
	// replies to it, when it has any.
	Versions *Versions `json:"versions,omitempty"`
}

// Versions is a message's place, from 1, among the Count versions at its point in the thread, which
// IDs lists in order.
type Versions struct {
	Index int     `json:"index"`
	Count int     `json:"count"`
	IDs   []int64 `json:"ids"`
}

// Stats is how an assistant message was written: its model, its length in tokens (as the server
// counted them, else its streamed pieces) and, in milliseconds, how long until its first token,
// first visible answer after reasoning, and in all; Stopped marks a reply the person stopped.
type Stats struct {
	Model         string `json:"model"`
	OutputTokens  int    `json:"outputTokens"`
	FirstTokenMS  int64  `json:"firstTokenMs,omitempty"`
	FirstAnswerMS int64  `json:"firstAnswerMs,omitempty"`
	DurationMS    int64  `json:"durationMs"`
	Stopped       bool   `json:"stopped,omitempty"`
}

// Match is a message a search found and the line of it that matched.
type Match struct {
	MessageID int64  `json:"messageId"`
	Line      string `json:"line"`
}

// ConversationFacets lists which filter choices actually exist among the account's conversations.
type ConversationFacets struct {
	Models    []string `json:"models"`
	HasMedia  bool     `json:"hasMedia"`
	HasPinned bool     `json:"hasPinned"`
}
