package listing

import "github.com/maxexcloo/studio/internal/events"

var (
	CollectionDeleted = events.Of[events.Removed]("gallery.collection.deleted")
	CollectionSaved   = events.Of[Collection]("gallery.collection.saved")
	ViewDeleted       = events.Of[events.Removed]("gallery.view.deleted")
	ViewSaved         = events.Of[View]("gallery.view.saved")
)
