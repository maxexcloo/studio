package recentprompts

import "github.com/maxexcloo/studio/internal/events"

// PromptRemoved is a saved prompt that is gone, or every one with no ID.
type PromptRemoved struct {
	ID string `json:"id,omitempty"`
}

var (
	PromptChanged  = events.Of[PromptRecord]("prompt.changed")
	PromptsRemoved = events.Of[PromptRemoved]("prompt.removed")
)
