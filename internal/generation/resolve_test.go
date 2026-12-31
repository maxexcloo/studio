package generation

import (
	"database/sql"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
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

// serving is a service whose Radiance lists catalogue, and an account of it.
func serving(t *testing.T, catalogue string) (Service, accounts.Account) {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, catalogue)
	}))
	t.Cleanup(upstream.Close)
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
	client := radiance.New(upstream.URL, "")
	return Service{Services: plugin.Services{Store: db, Radiance: client, Enabled: func(string) bool { return true },
		Queue: queue.New(ctx, db, nil, nil, provider.Radiance(db, nil, client, 0))}}, a
}

// Clips that start from a picture, wherever they are asked for, run on a video model that can: a default or a
// class that makes video from words alone gives way, and says it switched.
func TestAClipFromAPictureRunsOnAModelThatStartsFromOne(t *testing.T) {
	t.Parallel()
	const catalogue = `{"data":[{"id":"words","object":"model","state":"resident","capabilities":{"video_generation":true,"video_image_cond":false}},
		{"id":"frames","object":"model","state":"cold","capabilities":{"video_generation":true}},
		{"id":"others","object":"model","state":"cold","capabilities":{"video_generation":true}}]}`
	ctx := t.Context()
	s, a := serving(t, catalogue)
	db := s.Store
	chosen := func(model string) {
		t.Helper()
		if _, err := db.Settings.PatchPreferences(ctx, a.ID, settings.Preferences{WorkOverrides: settings.WorkOverrides{VideoModel: &model}}); err != nil {
			t.Fatal(err)
		}
	}
	db.Models.SetRoles(models.Roles{VideoFast: "words"})
	for _, c := range []struct {
		name, chosen, tier string
		role               Role
		want               string
		switched           bool
	}{
		{"words", "words", "", RoleVideo, "words", false},
		{"a picture", "words", "", RoleAnimate, "frames", true},
		{"a picture, on a class", "words", settings.SpeedFast, RoleAnimate, "frames", true},
		{"a picture, on a model that takes one", "frames", "", RoleAnimate, "frames", false},
	} {
		chosen(c.chosen)
		if got, err := s.ResolveModel(ctx, a, c.role, c.tier); err != nil || got.Model != c.want || got.Switched != c.switched {
			t.Errorf("%s came to %+v, %v", c.name, got, err)
		}
	}
	chosen("words")
	for name, c := range map[string]struct {
		request Request
		want    string
	}{
		"no picture":              {Request{Kind: "video"}, "words"},
		"a picture":               {Request{Kind: "video", References: []int64{1}}, "frames"},
		"a picture of a class":    {Request{Kind: "video", References: []int64{1}, Tier: "fast"}, "frames"},
		"a picture to start from": {Request{Kind: "video", References: []int64{2, 1}, Roles: []string{"reference", "start"}}, "frames"},
		"a picture to refer to":   {Request{Kind: "video", References: []int64{1}, Roles: []string{"reference"}}, "words"},
	} {
		if got, _, err := s.unnamedModel(ctx, a, c.request, false); err != nil || got != c.want {
			t.Errorf("a clip of %s runs on %q, %v; want %q", name, got, err, c.want)
		}
	}

	// Where Taste never uses the one it would move to, it moves to another that starts from a picture.
	s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "models", ID: "frames", Never: true}}}}}})
	if got, _, err := s.unnamedModel(ctx, a, Request{Kind: "video", References: []int64{1}}, false); err != nil || got != "others" {
		t.Errorf("with that model never used, a clip of a picture runs on %q, %v", got, err)
	}
}

// A clip from a picture keeps to the class asked for, or to that of the default giving way, and takes the other
// class's only where its own has none that starts from one.
func TestAClipFromAPictureKeepsItsClass(t *testing.T) {
	t.Parallel()
	const words, frames = `{"video_generation":true,"video_image_cond":false}`, `{"video_generation":true}`
	card := func(id, state, speed, capabilities string) string {
		return `{"id":"` + id + `","object":"model","state":"` + state + `","metadata":{"speed":"` + speed + `"},"capabilities":` + capabilities + `}`
	}
	// The fast ones are loaded, so nothing but the class puts a quality one first.
	fastWords, qualityWords := card("fast-words", "resident", "fast", words), card("quality-words", "resident", "quality", words)
	fastFrames, qualityFrames := card("fast-frames", "resident", "fast", frames), card("quality-frames", "cold", "quality", frames)
	for name, c := range map[string]struct {
		catalogue    []string
		chosen, tier string
		want         string
	}{
		"quality asked for":                    {[]string{fastWords, qualityWords, fastFrames, qualityFrames}, "", "quality", "quality-frames"},
		"fast asked for":                       {[]string{fastWords, qualityWords, qualityFrames, fastFrames}, "quality-words", "fast", "fast-frames"},
		"quality the default":                  {[]string{fastWords, qualityWords, fastFrames, qualityFrames}, "quality", "", "quality-frames"},
		"a quality model the default":          {[]string{fastWords, qualityWords, fastFrames, qualityFrames}, "quality-words", "", "quality-frames"},
		"a fast model the default":             {[]string{fastWords, qualityWords, qualityFrames, fastFrames}, "fast-words", "", "fast-frames"},
		"quality asked for, with none of it":   {[]string{fastWords, qualityWords, fastFrames}, "", "quality", "fast-frames"},
		"a fast default, with none of its own": {[]string{fastWords, qualityWords, qualityFrames}, "fast-words", "", "quality-frames"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a := serving(t, `{"data":[`+strings.Join(c.catalogue, ",")+`]}`)
			s.Store.Models.SetRoles(models.Roles{VideoFast: "fast-words", VideoQuality: "quality-words"})
			if _, err := s.Store.Settings.PatchPreferences(t.Context(), a.ID, settings.Preferences{WorkOverrides: settings.WorkOverrides{VideoModel: &c.chosen}}); err != nil {
				t.Fatal(err)
			}
			if got, err := s.ResolveModel(t.Context(), a, RoleAnimate, c.tier); err != nil || got.Model != c.want || !got.Switched {
				t.Errorf("the role came to %+v, %v; want %q", got, err, c.want)
			}
			if got, switched, err := s.unnamedModel(t.Context(), a, Request{Kind: "video", References: []int64{1}, Tier: c.tier}, false); err != nil || got != c.want || !switched {
				t.Errorf("a call came to %q, %v, %v; want %q", got, switched, err, c.want)
			}
		})
	}
}
