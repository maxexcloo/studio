package characters

import "github.com/maxexcloo/studio/internal/events"

var (
	CharacterDeleted = events.Of[events.RemovedID]("character.deleted")
	CharacterSaved   = events.Of[Character]("character.saved")
)
