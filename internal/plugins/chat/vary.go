package chat

import (
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

// openScenes has a reply leave open scenes to Studio's writers, a call each with an idea of its own
// chosen first, as a chat's model left to itself writes the same few.
const openScenes = "\nWhere the person leaves a new picture's scene open, even for one picture, call generate with scenes, as many as they ask for; write prompts yourself only for scenes they describe.\n"

// varied is the chat's Variety for its writer and, unless it is low, what follows each message: who
// writes open scenes. They come apart, as the system prompt stays the same across turns for prefix
// caching.
func varied(c wire.Conversation) (text, choices string) {
	if c.Variety == "low" {
		return radiance.Variety["low"], ""
	}
	return radiance.Variety[c.Variety], openScenes
}
