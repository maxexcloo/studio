package settings_test

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A reset keeps the words another tab saves just after it could first have read them, and clears the settings.
func TestAResetKeepsWordsSavedMeanwhile(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner := testsqlite.OpenOwned(t)
	patch := func(p settings.Preferences) error {
		_, err := db.Settings.PatchPreferences(ctx, owner, p)
		return err
	}
	if err := patch(settings.Preferences{ChatDraft: new("before"), ChatMemory: new("likes birds")}); err != nil {
		t.Fatal(err)
	}
	saved := false
	testsqlite.AfterFirstRow(t, db, "FROM account_preferences", func() error {
		// The save reads them again itself.
		if saved {
			return nil
		}
		saved = true
		return patch(settings.Preferences{ChatDraft: new("typed meanwhile")})
	})
	if _, err := db.Settings.ResetPreferences(ctx, owner); err != nil {
		t.Fatal(err)
	}
	// Where the reset doesn't read outside its write, the first read here is what the words come after.
	var got settings.Preferences
	for range 2 {
		var err error
		if got, err = db.Settings.Preferences(ctx, owner); err != nil {
			t.Fatal(err)
		}
	}
	if got.ChatDraft == nil || *got.ChatDraft != "typed meanwhile" || got.ChatMemory != nil {
		t.Errorf("after a reset: %+v", got)
	}
}
