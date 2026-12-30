package jobs

import "github.com/maxexcloo/studio/internal/events"

// Cleared counts the jobs cleared from the queue.
type Cleared struct {
	Cleared int64 `json:"cleared"`
}

// The events more than one part of Studio publishes or observes. Others sit beside what publishes them.
var (
	JobCancelled      = events.Of[Job]("job.cancelled")
	JobCancelling     = events.Of[Job]("job.cancelling")
	JobDone           = events.Of[Job]("job.done")
	JobFailed         = events.Of[Job]("job.failed")
	JobFallback       = events.Of[Job]("job.fallback")
	JobProgress       = events.Of[Job]("job.progress")
	JobQueued         = events.Of[Job]("job.queued")
	QueueCleared      = events.Of[Cleared]("queue.cleared")
	QueueMoved        = events.Of[[]Job]("queue.moved")
	QueueStateChanged = events.Of[QueueState]("queue.state")
)
