package settings

import "github.com/maxexcloo/studio/internal/events"

var (
	PreferencesChanged = events.Of[Preferences]("preferences.changed")
	RecipesChanged     = events.Of[struct{}]("recipes.changed")
	WorkSaved          = events.Of[SavedWork]("settings.work")
)
