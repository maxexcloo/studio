package generation

import (
	"database/sql"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// A run's own model goes first, then the account's, then Studio's, then the best ready, and an
// uncensored version stands in only for a default, only where the account prefers and may use it.
func TestResolveModelKeepsOneOrder(t *testing.T) {
	t.Parallel()
	const image, inpaint, pool = radiancefake.ImageModel, radiancefake.InpaintModel, radiancefake.PoolModel
	yes, quality, own, none := true, settings.SpeedQuality, inpaint, ""
	for name, c := range map[string]struct {
		explicit string
		prefs    settings.WorkOverrides
		studio   models.Roles
		// versions are the Uncensored Versions Library's records name.
		versions map[string]string
		denied   bool
		want     Resolution
	}{
		"the run's own":                     {explicit: pool, prefs: settings.WorkOverrides{ImageModel: &own}, studio: models.Roles{ImageFast: image}, want: Resolution{Model: pool, Reason: statistics.ReasonNamed}},
		"the account's over Studio's":       {prefs: settings.WorkOverrides{ImageModel: &own}, studio: models.Roles{ImageFast: image, ImageQuality: image}, want: Resolution{Model: inpaint, Reason: statistics.ReasonAccount}},
		"Studio's":                          {studio: models.Roles{ImageFast: image}, want: Resolution{Model: image, Reason: statistics.ReasonDefault}},
		"Studio's where unset":              {prefs: settings.WorkOverrides{ImageModel: &none}, studio: models.Roles{ImageFast: image}, want: Resolution{Model: image, Reason: statistics.ReasonDefault}},
		"the account's class, by Studio":    {prefs: settings.WorkOverrides{ImageModel: &quality}, studio: models.Roles{ImageFast: image, ImageQuality: inpaint}, want: Resolution{Model: inpaint, Reason: statistics.ReasonDefault}},
		"the run's class, by Studio":        {explicit: quality, prefs: settings.WorkOverrides{ImageModel: &own}, studio: models.Roles{ImageQuality: image}, want: Resolution{Model: image, Reason: statistics.ReasonDefault}},
		"the best ready":                    {want: Resolution{Model: radiancefake.ColdModel, Reason: statistics.ReasonReady}},
		"a version nobody prefers":          {prefs: settings.WorkOverrides{ImageModel: &own}, versions: map[string]string{inpaint: pool}, want: Resolution{Model: inpaint, Reason: statistics.ReasonAccount}},
		"a version of the account's":        {prefs: settings.WorkOverrides{ImageModel: &own, PreferUncensored: &yes}, versions: map[string]string{inpaint: pool}, want: Resolution{Model: pool, Reason: statistics.ReasonUncensored}},
		"never Studio's over the account's": {prefs: settings.WorkOverrides{ImageModel: &own, PreferUncensored: &yes}, studio: models.Roles{ImageFast: image}, versions: map[string]string{image: pool}, want: Resolution{Model: inpaint, Reason: statistics.ReasonAccount}},
		"a version of Studio's":             {prefs: settings.WorkOverrides{PreferUncensored: &yes}, studio: models.Roles{ImageFast: image}, versions: map[string]string{image: pool}, want: Resolution{Model: pool, Reason: statistics.ReasonUncensored}},
		"never over the run's own":          {explicit: image, prefs: settings.WorkOverrides{PreferUncensored: &yes}, versions: map[string]string{image: pool}, want: Resolution{Model: image, Reason: statistics.ReasonNamed}},
		"a version that is gone":            {prefs: settings.WorkOverrides{PreferUncensored: &yes}, studio: models.Roles{ImageFast: image}, versions: map[string]string{image: "gone"}, want: Resolution{Model: image, Reason: statistics.ReasonDefault}},
		"a version not allowed":             {prefs: settings.WorkOverrides{PreferUncensored: &yes}, denied: true, studio: models.Roles{ImageFast: image}, versions: map[string]string{image: pool}, want: Resolution{Model: image, Reason: statistics.ReasonDefault}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			db, err := store.Open(ctx, filepath.Join(t.TempDir(), "studio.db"))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { db.Close() })
			if err := library.Migrate(ctx, db); err != nil {
				t.Fatal(err)
			}
			a, err := db.Accounts.Account(ctx, "person", "Person")
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Write(ctx, func(tx *sql.Tx) error {
				if _, err := tx.ExecContext(ctx, `UPDATE account_groups SET features='{"uncensoredModels":true}'`); err != nil {
					return err
				}
				for model, version := range c.versions {
					if _, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version,reviewed_at)
						VALUES (0,'models',?1,?1,'',json_object('kind','image','uncensoredVersion',?2),0,1,1)`, model, version); err != nil {
						return err
					}
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Settings.PatchPreferences(ctx, a.ID, settings.Preferences{WorkOverrides: c.prefs}); err != nil {
				t.Fatal(err)
			}
			a.Access.Features = map[string]bool{"uncensoredModels": !c.denied}
			db.Models.SetRoles(c.studio)
			client := radiance.New(upstream.URL, "")
			s := Service{Services: plugin.Services{Store: db, Radiance: client, Enabled: func(string) bool { return true },
				Queue: queue.New(ctx, db, nil, nil, provider.Radiance(db, nil, client, 0))}}
			if got, err := s.ResolveModel(ctx, a, RoleImage, c.explicit); err != nil || got != c.want {
				t.Errorf("came to %+v, want %+v: %v", got, c.want, err)
			}
		})
	}
}
