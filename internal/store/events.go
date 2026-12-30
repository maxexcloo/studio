package store

import "github.com/maxexcloo/studio/internal/events"

// PromptRemoved is a saved prompt that is gone, or every one with no ID.
type PromptRemoved struct {
	ID string `json:"id,omitempty"`
}

// Cleared counts the jobs cleared from the queue.
type Cleared struct {
	Cleared int64 `json:"cleared"`
}

// The events more than one part of Studio publishes or observes. Others sit beside what publishes them.
var (
	CharacterDeleted   = events.Of[events.RemovedID]("character.deleted")
	CharacterSaved     = events.Of[Character]("character.saved")
	CollectionDeleted  = events.Of[events.Removed]("gallery.collection.deleted")
	CollectionSaved    = events.Of[Collection]("gallery.collection.saved")
	GalleryPurged      = events.Of[events.IDs]("gallery.purged")
	GalleryUnviewed    = events.Of[events.IDs]("gallery.unviewed")
	GalleryViewed      = events.Of[events.IDs]("gallery.viewed")
	JobCancelled       = events.Of[Job]("job.cancelled")
	JobCancelling      = events.Of[Job]("job.cancelling")
	JobDone            = events.Of[Job]("job.done")
	JobFailed          = events.Of[Job]("job.failed")
	JobFallback        = events.Of[Job]("job.fallback")
	JobProgress        = events.Of[Job]("job.progress")
	JobQueued          = events.Of[Job]("job.queued")
	MediaCreated       = events.Of[Media]("media.created")
	MediaDeleted       = events.Of[events.RemovedID]("media.deleted")
	MediaEmbedded      = events.Of[events.IDs]("media.embedded")
	MediaMarked        = events.Of[Media]("media.marked")
	MediaUpdated       = events.Of[Media]("media.updated")
	MediaVerdict       = events.Of[Media]("media.verdict")
	PreferencesChanged = events.Of[Preferences]("preferences.changed")
	PromptChanged      = events.Of[PromptRecord]("prompt.changed")
	PromptsRemoved     = events.Of[PromptRemoved]("prompt.removed")
	QueueCleared       = events.Of[Cleared]("queue.cleared")
	QueueMoved         = events.Of[[]Job]("queue.moved")
	QueueStateChanged  = events.Of[QueueState]("queue.state")
	RecipesChanged     = events.Of[struct{}]("recipes.changed")
	ReferenceSaved     = events.Of[Media]("reference.saved")
	SetUpdated         = events.Of[GallerySet]("set.updated")
	ViewDeleted        = events.Of[events.Removed]("gallery.view.deleted")
	ViewSaved          = events.Of[View]("gallery.view.saved")
	WorkSaved          = events.Of[SavedWork]("settings.work")
)
