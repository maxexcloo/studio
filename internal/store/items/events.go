package items

import "github.com/maxexcloo/studio/internal/events"

var (
	GalleryPurged   = events.Of[events.IDs]("gallery.purged")
	GalleryUnviewed = events.Of[events.IDs]("gallery.unviewed")
	GalleryViewed   = events.Of[events.IDs]("gallery.viewed")
	MediaCreated    = events.Of[Media]("media.created")
	MediaDeleted    = events.Of[events.RemovedID]("media.deleted")
	MediaEmbedded   = events.Of[events.IDs]("media.embedded")
	MediaMarked     = events.Of[Media]("media.marked")
	MediaUpdated    = events.Of[Media]("media.updated")
	MediaVerdict    = events.Of[Media]("media.verdict")
	ReferenceSaved  = events.Of[Media]("reference.saved")
	SetUpdated      = events.Of[GallerySet]("set.updated")
)
