package plugin

import (
	"context"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// SavesChanged tells other parts what an account saved from an outside site, or no longer keeps.
var SavesChanged = events.Of[Saves]("browse.saved")

// Saves are the items of Site (civitai, reddit) an account just liked or imported, the first the
// newest, or with Removed just unliked or hid. Its plugin publishes them once they are written.
type Saves struct {
	Site    string `json:"site"`
	Items   []Save `json:"items"`
	Removed bool   `json:"removed,omitempty"`
}

// Unseen keeps the event from browsers, which hear each site's own.
func (Saves) Unseen() bool { return true }

// Save names one saved item by its site's key, as Hides does.
type Save struct {
	Key string `json:"key"`
	// Kind is image or video; empty when it was removed.
	Kind string `json:"kind,omitempty"`
	// MediaID is the account's gallery item, once imported.
	MediaID int64 `json:"mediaId,omitempty"`
}

// Saved is what a site says of an item an account saved: enough to make something of it without
// showing any model the item itself.
type Saved struct {
	Kind string
	// Prompt is what it was generated from, and empty unless its post or file says; Title and Caption
	// are what whoever posted it wrote.
	Prompt, Title, Caption string
	// Shape is its width over its height, 0 when unknown.
	Shape float64
	// LoRAs are the installed LoRAs it was made with, by Library ID, which the account may use.
	LoRAs []string
	// Picture is its still, for a vision model to describe.
	Picture Picture
}

// SavedReader reads an item an account saved from one site, by its key there; sql.ErrNoRows where it
// has nothing to show.
type SavedReader func(ctx context.Context, a accounts.Account, key string) (Saved, error)
