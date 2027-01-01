package queue_test

import (
	"database/sql"
	"path/filepath"
	"slices"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// A job that leaves the cloud tries the same defaults new work starts on (generation.ResolveModel), each after its
// uncensored version, and defaults that can't be read are an error rather than none.
func TestAStandInTriesTheAccountsDefaults(t *testing.T) {
	t.Parallel()
	yes, own, edits, quality := true, "mine", "editor", settings.SpeedQuality
	studio := models.Roles{ImageFast: "fast", ImageQuality: "quality", VideoFast: "clips"}
	image, edit := jobs.Job{Kind: "image"}, jobs.Job{Kind: "image", References: []provenance.Reference{{ID: 1}}}
	for name, c := range map[string]struct {
		prefs  settings.WorkOverrides
		job    jobs.Job
		denied bool
		want   []string
	}{
		"Studio's":                    {job: image, want: []string{"fast"}},
		"Studio's for clips":          {job: jobs.Job{Kind: "video"}, want: []string{"clips"}},
		"the account's":               {prefs: settings.WorkOverrides{ImageModel: &own}, job: image, want: []string{"mine"}},
		"the account's class":         {prefs: settings.WorkOverrides{ImageModel: &quality}, job: image, want: []string{"quality"}},
		"an edit's first":             {prefs: settings.WorkOverrides{ImageModel: &own, EditModel: &edits}, job: edit, want: []string{"editor", "mine"}},
		"no edit's for a new picture": {prefs: settings.WorkOverrides{EditModel: &edits}, job: image, want: []string{"fast"}},
		"versions preferred":          {prefs: settings.WorkOverrides{EditModel: &edits, PreferUncensored: &yes}, job: edit, want: []string{"editor", "fast-open", "fast"}},
		"versions not allowed":        {prefs: settings.WorkOverrides{PreferUncensored: &yes}, denied: true, job: image, want: []string{"fast"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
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
				_, err := tx.ExecContext(ctx, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version,reviewed_at)
					VALUES (0,'models','fast','fast','','{"kind":"image","uncensoredVersion":"fast-open"}',0,1,1)`)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Settings.PatchPreferences(ctx, a.ID, settings.Preferences{WorkOverrides: c.prefs}); err != nil {
				t.Fatal(err)
			}
			a.Access.Features = map[string]bool{"uncensoredModels": !c.denied}
			db.Models.SetRoles(studio)
			q := queue.New(ctx, db, nil, nil, nil)
			if got, err := q.OwnModels(ctx, a, c.job); err != nil || !slices.Equal(got, c.want) {
				t.Errorf("tries %q, want %q: %v", got, c.want, err)
			}
			db.Close()
			if got, err := q.OwnModels(ctx, a, c.job); err == nil {
				t.Errorf("tries %q where the defaults can't be read", got)
			}
		})
	}
}
