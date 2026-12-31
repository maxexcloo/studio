package voices

import "github.com/maxexcloo/studio/internal/events"

var (
	VoiceDeleted = events.Of[events.RemovedID]("voice.deleted")
	VoiceSaved   = events.Of[Voice]("voice.saved")
)
