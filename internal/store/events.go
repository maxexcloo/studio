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
	CollectionDeleted = events.Of[events.Removed]("gallery.collection.deleted")
	CollectionSaved   = events.Of[Collection]("gallery.collection.saved")
	JobCancelled      = events.Of[Job]("job.cancelled")
	JobCancelling     = events.Of[Job]("job.cancelling")
	JobDone           = events.Of[Job]("job.done")
	JobFailed         = events.Of[Job]("job.failed")
	JobFallback       = events.Of[Job]("job.fallback")
	JobProgress       = events.Of[Job]("job.progress")
	JobQueued         = events.Of[Job]("job.queued")
	PromptChanged     = events.Of[PromptRecord]("prompt.changed")
	PromptsRemoved    = events.Of[PromptRemoved]("prompt.removed")
	QueueCleared      = events.Of[Cleared]("queue.cleared")
	QueueMoved        = events.Of[[]Job]("queue.moved")
	QueueStateChanged = events.Of[QueueState]("queue.state")
	ViewDeleted       = events.Of[events.Removed]("gallery.view.deleted")
	ViewSaved         = events.Of[View]("gallery.view.saved")
)
