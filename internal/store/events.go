package store

import "github.com/maxexcloo/studio/internal/events"

// Removed names a record an event says is gone.
type Removed struct {
	ID string `json:"id"`
}

// RemovedID is Removed for a record numbered by the database.
type RemovedID struct {
	ID int64 `json:"id"`
}

// IDs are the gallery items an event is about.
type IDs struct {
	IDs []int64 `json:"ids"`
}

// AccessChange is an account or group whose access changed.
type AccessChange struct {
	AccountID int64  `json:"accountId"`
	GroupID   string `json:"groupId"`
}

// PromptRemoved is a saved prompt that is gone, or every one with no ID.
type PromptRemoved struct {
	ID string `json:"id,omitempty"`
}

// Cleared counts the jobs cleared from the queue.
type Cleared struct {
	Cleared int64 `json:"cleared"`
}

// ModelLoading is a model Radiance is loading for a request.
type ModelLoading struct {
	Model string `json:"model"`
}

// ModelWaiting is how far Radiance has got with a model that text being written for the account waits
// on, such as "Loading Qwen · 40% Read"; empty once it waits no more.
type ModelWaiting struct {
	Model   string `json:"model"`
	Waiting string `json:"waiting"`
}

// Last reports whether the text waits no more.
func (w ModelWaiting) Last() bool { return w.Waiting == "" }

// The events more than one part of Studio publishes or observes. Others sit beside what publishes them.
var (
	AccountChanged     = events.Of[AccessChange]("account.changed")
	CharacterDeleted   = events.Of[RemovedID]("character.deleted")
	CharacterSaved     = events.Of[Character]("character.saved")
	CollectionDeleted  = events.Of[Removed]("gallery.collection.deleted")
	CollectionSaved    = events.Of[Collection]("gallery.collection.saved")
	GalleryPurged      = events.Of[IDs]("gallery.purged")
	GalleryUnviewed    = events.Of[IDs]("gallery.unviewed")
	GalleryViewed      = events.Of[IDs]("gallery.viewed")
	GroupChanged       = events.Of[AccessChange]("group.changed")
	GroupDefault       = events.Of[AccessChange]("group.default")
	JobCancelled       = events.Of[Job]("job.cancelled")
	JobCancelling      = events.Of[Job]("job.cancelling")
	JobDone            = events.Of[Job]("job.done")
	JobFailed          = events.Of[Job]("job.failed")
	JobFallback        = events.Of[Job]("job.fallback")
	JobProgress        = events.Of[Job]("job.progress")
	JobQueued          = events.Of[Job]("job.queued")
	MediaCreated       = events.Of[Media]("media.created")
	MediaDeleted       = events.Of[RemovedID]("media.deleted")
	MediaEmbedded      = events.Of[IDs]("media.embedded")
	MediaMarked        = events.Of[Media]("media.marked")
	MediaUpdated       = events.Of[Media]("media.updated")
	MediaVerdict       = events.Of[Media]("media.verdict")
	ModelLoads         = events.Of[ModelLoading]("model.loading")
	ModelWaits         = events.Of[ModelWaiting]("model.waiting")
	PreferencesChanged = events.Of[Preferences]("preferences.changed")
	PromptChanged      = events.Of[PromptRecord]("prompt.changed")
	PromptsRemoved     = events.Of[PromptRemoved]("prompt.removed")
	QueueCleared       = events.Of[Cleared]("queue.cleared")
	QueueMoved         = events.Of[[]Job]("queue.moved")
	QueueStateChanged  = events.Of[QueueState]("queue.state")
	RecipesChanged     = events.Of[struct{}]("recipes.changed")
	ReferenceSaved     = events.Of[Media]("reference.saved")
	SessionRevoked     = events.Of[Removed]("session.revoked")
	SetUpdated         = events.Of[GallerySet]("set.updated")
	ViewDeleted        = events.Of[Removed]("gallery.view.deleted")
	ViewSaved          = events.Of[View]("gallery.view.saved")
	WorkSaved          = events.Of[SavedWork]("settings.work")
)
