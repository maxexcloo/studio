package wire

import (
	"cmp"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

type AllowRequest struct {
	ConversationPath
	CallID string `json:"-" path:"callId"`
	Always bool   `json:"always"`
}

type RunRequest struct {
	ConversationPath
	CallID    string          `json:"-" path:"callId"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

// OpeningMessage is the message a new conversation starts with, as sending one takes it.
type OpeningMessage struct {
	Content  string  `json:"content"`
	Images   []int64 `json:"images,omitempty"`
	Files    []int64 `json:"files,omitempty"`
	TimeZone string  `json:"timeZone,omitempty"`
}

type NewConversation struct {
	// ID is one the browser made up, so it can show the chat before Studio answers; left out, Studio
	// makes it.
	ID    string `json:"id,omitempty"`
	Title string `json:"title,omitempty"`
	// Model may be a preset's ID, which sets the whole chat up before the settings given.
	Model string `json:"model"`
	// Instructions start as the preset's, else the account's Chat Instructions, unless given.
	ConversationSettings
	// Message is answered at once. One that can't be sent makes no conversation.
	Message *OpeningMessage `json:"message,omitempty"`
}

type FileUpload struct {
	plugin.File
	Name string `json:"-" query:"name"`
}

// ListedTool is a tool as the chat model sees it, with the title people read and whether a person
// may run its calls again.
type ListedTool struct {
	radiance.ToolDefinition
	Title string `json:"title"`
	Rerun bool   `json:"rerun,omitempty"`
}

// maxServers bounds how many outside MCP servers one chat may call.
const maxServers = 50

// SavedPreset is a route's preset, by the name it is saved under.
type SavedPreset struct {
	Saved string `json:"-" query:"name"`
}

type PresetForm struct {
	SavedPreset
	settings.ChatPreset
}

type ReadForm struct {
	ConversationPath
	Read
}

// ConversationPath is a route's conversation.
type ConversationPath struct {
	ID string `json:"-" path:"id"`
}

// MessagePath is a route's conversation and message.
type MessagePath struct {
	ConversationPath
	MessageID int64 `json:"-" path:"messageId" label:"message"`
}

type ConversationQuery struct {
	Query  string `json:"-" query:"q"`
	Sort   string `json:"-" query:"sort"`
	Media  string `json:"-" query:"media"`
	Pinned string `json:"-" query:"pinned"`
	Model  string `json:"-" query:"model"`
	After  string `json:"-" query:"after"`
}

type ConversationPage struct {
	Items     []Conversation      `json:"items"`
	NextAfter string              `json:"nextAfter"`
	Facets    *ConversationFacets `json:"facets,omitempty"`
}

// ConversationSettings are what a conversation starts with or changes, each left out staying as it
// is: a new one's as its preset or the account sets it.
type ConversationSettings struct {
	Instructions *string `json:"instructions,omitempty"`
	Thinking     *string `json:"thinking,omitempty"`
	Variety      *string `json:"variety,omitempty"`
	// Enhance is the chat's Enhance level, empty or "off" for none. EnhanceAddOns replaces its own
	// add-ons, and EnhanceDefault drops them so that it follows the account's Follow Guides again.
	Enhance        *string   `json:"enhance,omitempty"`
	EnhanceAddOns  *[]string `json:"enhanceAddOns,omitempty"`
	EnhanceDefault bool      `json:"enhanceDefault,omitempty"`
	// Temperature, TopP and FallbackModel are a preset's. An open conversation's are set only with
	// its model; left out, they are unset with it.
	Temperature   *float64 `json:"temperature,omitempty"`
	TopP          *float64 `json:"topP,omitempty"`
	FallbackModel *string  `json:"fallbackModel,omitempty"`
	// Servers replaces the outside MCP servers the chat may call; an empty list drops them all.
	Servers *[]string `json:"servers,omitempty"`
	// Characters replaces the saved characters the chat keeps; an empty list keeps none.
	Characters *[]int64 `json:"characters,omitempty"`
}

// Valid trims the settings and reports whether a conversation can take them.
func (c *ConversationSettings) Valid() bool {
	if c.Instructions != nil {
		*c.Instructions = strings.TrimSpace(*c.Instructions)
	}
	if c.Enhance != nil && *c.Enhance == settings.EnhanceOff {
		*c.Enhance = ""
	}
	return (c.Instructions == nil || len(*c.Instructions) <= settings.MaxChatInstructions) &&
		(c.Thinking == nil || slices.Contains(settings.Thinkings, *c.Thinking)) &&
		(c.Variety == nil || slices.Contains(settings.Varieties, *c.Variety)) &&
		settings.EnhanceValid(*cmp.Or(c.Enhance, new("")), c.EnhanceAddOns) && (c.EnhanceAddOns == nil || !c.EnhanceDefault) &&
		(c.Servers == nil || len(*c.Servers) <= maxServers) &&
		(c.Characters == nil || len(*c.Characters) <= capability.MaxReferences) &&
		settings.PresetsValid([]settings.ChatPreset{{Name: "chat", Temperature: c.Temperature, TopP: c.TopP, FallbackModel: *cmp.Or(c.FallbackModel, new(""))}})
}

// ServersJSON is the Servers column's new value, nil to keep the one it has.
func (c *ConversationSettings) ServersJSON() *string { return ListJSON(c.Servers) }

// ListJSON is a list as a column holds it, nil for one that isn't set.
func ListJSON(list *[]string) *string {
	if list == nil {
		return nil
	}
	raw, _ := json.Marshal(append([]string{}, *list...))
	return new(string(raw))
}

type ThreadQuery struct {
	ConversationPath
	// After pages from the first message on; Before pages back from the newest, which "0" asks for.
	After  string `json:"-" query:"after"`
	Before string `json:"-" query:"before"`
}

// ThreadPage is a conversation with up to 100 of its messages, and the reply streaming into it.
type ThreadPage struct {
	Conversation Conversation `json:"conversation"`
	Messages     []Message    `json:"messages"`
	NextAfter    int64        `json:"nextAfter"`
	// NextBefore pages on to the messages before these, on a page read back from the newest.
	NextBefore int64  `json:"nextBefore,omitempty"`
	Draft      *Draft `json:"draft"`
}

// ConversationEdit changes a conversation, keeping each field left out. Renaming or changing the
// model moves the conversation up the list and waits for its turn to end; the other settings change
// in place. A preset's ID as the model sets the chat up as the preset does, before the other fields,
// and a model without them drops the sampling and fallback a preset left.
type ConversationEdit struct {
	ConversationPath
	Title  *string `json:"title,omitempty"`
	Model  *string `json:"model,omitempty"`
	Pinned *bool   `json:"pinned,omitempty"`
	// Summary corrects what the model is told of the messages left out, once its turn has ended.
	Summary *string `json:"summary,omitempty"`
	ConversationSettings
}

type ForkRequest struct {
	ConversationPath
	MessageID int64 `json:"messageId"`
}

type UnsentMessage struct {
	ConversationPath
	Unsent string `json:"unsent"`
	// Was is the text this replaces, where one saved since on another device should stay.
	Was *string `json:"was,omitempty"`
}

type NewMessage struct {
	ConversationPath
	Content  string  `json:"content"`
	Images   []int64 `json:"images,omitempty"`
	Files    []int64 `json:"files,omitempty"`
	Model    string  `json:"model,omitempty"`
	Steer    bool    `json:"steer,omitempty"`
	TimeZone string  `json:"timeZone,omitempty"`
}

type EditedMessage struct {
	MessagePath
	Content  string  `json:"content"`
	Images   []int64 `json:"images,omitempty"`
	Files    []int64 `json:"files,omitempty"`
	Model    string  `json:"model,omitempty"`
	TimeZone string  `json:"timeZone,omitempty"`
}

type RegenerateRequest struct {
	ConversationPath
	MessageID int64  `json:"messageId,omitempty"`
	Model     string `json:"model,omitempty"`
	Continue  bool   `json:"continue,omitempty"`
}
