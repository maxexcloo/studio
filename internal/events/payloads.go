package events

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
