package plugin

import (
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/store"
)

// The events one plugin publishes and another observes. A plugin's own sit beside what publishes them.
var (
	ChatDeleted       = events.Of[store.Removed]("chat.conversation.deleted")
	ChatTurnEnded     = events.Of[ChatTurn]("chat.turn")
	DreamCardChanged  = events.Of[DreamCard]("dream.card")
	DreamStateChanged = events.Of[DreamState]("dream.state")
	TasteChanged      = events.Of[TasteChange]("taste.changed")
)

// TasteChange is what changed in an account's taste: asks, notes, preferences or suggestions.
type TasteChange struct {
	Action string `json:"action"`
}

// DreamCard is what changed on one of Dream's cards. A field that does not apply is left out.
type DreamCard struct {
	ID     int64  `json:"id"`
	Status string `json:"status,omitempty"`
	Error  string `json:"error,omitempty"`
	// Verdict is the choice that decided the card.
	Verdict      string `json:"verdict,omitempty"`
	TasteChanged bool   `json:"tasteChanged,omitempty"`
	// GalleryAdded and GalleryRemoved are the results a verdict showed or hid, given even when there are none.
	GalleryAdded   *[]int64 `json:"galleryAdded,omitempty"`
	GalleryRemoved *[]int64 `json:"galleryRemoved,omitempty"`
	// Reviewed is the item Studio scored, and AIScore its score.
	Reviewed int64 `json:"reviewed,omitempty"`
	AIScore  int   `json:"aiScore,omitempty"`
}

// DreamState is an account's Dream status, with its settings when those changed.
type DreamState struct {
	Status string `json:"status"`
	Error  string `json:"error"`
	// ResumesAt is when a waiting Dream resumes, in Unix milliseconds, or 0 when unknown.
	ResumesAt int64          `json:"resumesAt"`
	Paused    *bool          `json:"paused,omitempty"`
	Settings  *DreamSettings `json:"settings,omitempty"`
	Defaults  *DreamSettings `json:"defaults,omitempty"`
	Effective *DreamSettings `json:"effective,omitempty"`
}

// DreamSettings are an account's own Dream choices.
type DreamSettings struct {
	Images bool `json:"images"`
	Videos bool `json:"videos"`
	// PauseAfterUnseenImages and PauseAfterUnseenVideos are the unseen cards of each kind Dream stops at.
	PauseAfterUnseenImages int `json:"pauseAfterUnseenImages"`
	PauseAfterUnseenVideos int `json:"pauseAfterUnseenVideos"`
	// NeverPause keeps Dream making cards however many wait unseen.
	NeverPause     bool `json:"neverPause"`
	MixNew         int  `json:"mixNew"`
	MixComparisons int  `json:"mixComparisons"`
	MixExisting    int  `json:"mixExisting"`
	// Characters suggests a whole character at a time, made while images are.
	Characters bool `json:"characters"`
	// TargetLength is the length in seconds Dream continues a clip to after each Keep or Like; 0 is
	// off and -1 extends each kept clip once.
	TargetLength int `json:"targetLength"`
	// LongClips is how often Dream draws a long multi-beat clip on a model that makes them: off,
	// sometimes or often.
	LongClips string `json:"longClips"`
	// DraftFirst animates on a quick video model where a fuller one could remake the clip, and remakes
	// each such clip they like.
	DraftFirst bool `json:"draftFirst"`
	// UpscaleKept upscales results kept or liked this past week 2x, 4x or, on auto, images to a 4K
	// long side and clips 2x, on the first upscaler that takes them, one at a time while the
	// account's own work is idle, or is off.
	UpscaleKept string `json:"upscaleKept"`
	// Exploration is how far new ideas stray from what they like: familiar, balanced or exploratory.
	Exploration string `json:"exploration"`
	// LearnCivitai and LearnReddit let project suggestions learn from what the person saved there.
	LearnCivitai bool `json:"learnCivitai"`
	LearnReddit  bool `json:"learnReddit"`
}

// ChatTurn is a chat reply that ended: idle once finished, stopped or failed.
type ChatTurn struct {
	ConversationID string `json:"conversationId"`
	Turn           string `json:"turn"`
	Status         string `json:"status"`
	Error          string `json:"error"`
	Title          string `json:"title"`
}
