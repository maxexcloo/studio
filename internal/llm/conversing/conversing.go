// Package conversing is a chat's reply: what its model is told, how much of the thread fits beside that, and the
// brief that stands in for what doesn't.
//
// Chat looks up what a reply should know (the person's instructions, their taste, the models, the project, the work
// it queued) and hands it over as plain values; the words around them are here.
package conversing

import "github.com/maxexcloo/studio/internal/radiance"

// Message is a line of a chat's thread as its model reads it, by the ID it is saved under. One without an ID is only
// the turn's own, and no words of the person's.
type Message struct {
	ID int64
	radiance.ChatMessage
	// Images are the gallery items a message of the person's carries.
	Images []int64
}
