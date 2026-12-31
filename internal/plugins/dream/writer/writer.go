package writer

import "time"

// The idea writer's bounds: how much history it reads and shows, and how long it may take.
const (
	RecentDisliked = 10
	ShownNotes     = 2
	ShownSaved     = 12
	// WriterWait bounds a card's ideas and its prompts together.
	WriterWait = 3 * time.Minute
	// SimilarPause is how long a Too Similar pass keeps its subject out of new ideas.
	SimilarPause = 14 * 24 * time.Hour
)
