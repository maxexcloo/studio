package worker

import (
	"context"
	"database/sql"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/queue/provider"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// A character Dream can't make is dropped, but one from Taste's old cast is tried on three days.
func TestACharacterDreamCannotMakeIsGivenUp(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	s := New(&core.Service{Store: db, Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	for character, want := range map[string][]string{`{}`: {"withdrawn"}, `{"words":"an old diver"}`: {"pending", "pending", "withdrawn"}} {
		var id int64
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,kind,status,prompt,reason,created_at,inputs)
				VALUES (?,'set',6,'character','image','generating','','',0,json_object('character',json(?))) RETURNING id`, a.ID, character).Scan(&id)
		}); err != nil {
			t.Fatal(err)
		}
		for i, status := range want {
			if err := s.giveUpCharacter(ctx, a.ID, id, time.UnixMilli(5)); err != nil {
				t.Fatal(err)
			}
			var got string
			var tried int64
			if err := db.Read(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, "SELECT status,inputs->>'$.character.tried' FROM dream_cards WHERE id=?", id).Scan(&got, &tried)
			}); err != nil || got != status || tried != 5 {
				t.Fatalf("%s after failure %d is %s, tried %d, want %s: %v", character, i+1, got, tried, status, err)
			}
		}
	}
}

// A picture that runs again since the step read its failure keeps its character.
func TestACharacterWhosePictureRunsAgainIsKept(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamtest.DreamStore(t)
	s := New(&core.Service{Store: db, Scheduler: core.NewScheduler(), Publish: func(int64, string, any) error { return nil }})
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(id,account_id,format,members,source,kind,status,prompt,reason,created_at,inputs)
			VALUES (1,?,'set',6,'character','image','generating','','',0,'{"character":{}}')`, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO jobs(id,account_id,kind,model,request,status,created_at,updated_at)
			VALUES (1,?1,'image','fixture','{}','failed',0,0),(2,?1,'image','fixture','{}','queued',0,0)`, a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO dream_jobs(card_id,job_id,active) VALUES (1,1,0),(1,2,1)")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.giveUpCharacter(ctx, a.ID, 1, time.UnixMilli(5)); err != nil {
		t.Fatal(err)
	}
	var status string
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT status FROM dream_cards WHERE id=1").Scan(&status)
	}); err != nil || status != "generating" {
		t.Fatalf("a character with a picture queued is %s: %v", status, err)
	}
}

func TestACharacterStatesAnAdultsAge(t *testing.T) {
	t.Parallel()
	for appearance, want := range map[string]bool{
		"a sailor, 34 years old": true, "a sailor in her early thirties": true, "a sailor": false,
		"a dancer in a dress from the twenties": false, "a singer popular in the twenties": false,
		"a teenager in her twenties": false, "a 17-year-old sailor": false,
	} {
		if got := adult(appearance); got != want {
			t.Errorf("%q is an adult: %v", appearance, got)
		}
	}
}

// Without a choice of the account's, every model may make a character, whatever its class or Studio's own for one.
func TestACharactersModelFollowsOnlyTheAccountsChoice(t *testing.T) {
	t.Parallel()
	models := []string{"quick", "slow", "slower"}
	speed := func(id string) string {
		if id == "quick" {
			return settings.SpeedFast
		}
		return settings.SpeedQuality
	}
	for name, test := range map[string]struct {
		own      string
		resolved generation.Resolution
		chosen   string
		among    []string
	}{
		"nothing chosen":              {"", generation.Resolution{Model: "quick", Reason: statistics.ReasonDefault}, "", models},
		"a model":                     {"slow", generation.Resolution{Model: "slow", Reason: statistics.ReasonAccount}, "slow", models},
		"a model's version":           {"slow", generation.Resolution{Model: "slower", Reason: statistics.ReasonUncensored}, "slower", models},
		"a version that can't":        {"slow", generation.Resolution{Model: "resting", Reason: statistics.ReasonUncensored}, "slow", models},
		"a model that is gone":        {"gone", generation.Resolution{Model: "quick", Reason: statistics.ReasonReady, Switched: true}, "", models},
		"a class":                     {settings.SpeedQuality, generation.Resolution{Model: "slow", Reason: statistics.ReasonReady}, "", models[1:]},
		"a class with Studio's model": {settings.SpeedQuality, generation.Resolution{Model: "slower", Reason: statistics.ReasonDefault}, "slower", models},
	} {
		if chosen, among := characterModels(test.own, test.resolved, models, speed); chosen != test.chosen || !slices.Equal(among, test.among) {
			t.Errorf("%s: %q among %v, want %q among %v", name, chosen, among, test.chosen, test.among)
		}
	}
}

// A character is made on what the account's own image model comes to everywhere else, its uncensored version
// included, and on Dream's own choice where the account chose none.
func TestACharacterIsMadeOnTheAccountsModel(t *testing.T) {
	t.Parallel()
	const own, version = radiancefake.InpaintModel, radiancefake.ImageModel
	yes, chosen := true, own
	for name, c := range map[string]struct {
		prefs settings.WorkOverrides
		never string
		want  string
	}{
		"its own":                {prefs: settings.WorkOverrides{ImageModel: &chosen}, want: own},
		"its version":            {prefs: settings.WorkOverrides{ImageModel: &chosen, PreferUncensored: &yes}, want: version},
		"its version is a Never": {prefs: settings.WorkOverrides{ImageModel: &chosen, PreferUncensored: &yes}, never: version, want: own},
		// Studio's own default is no choice of theirs: of two as good, the one already open goes first.
		"none": {want: version},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			upstream := httptest.NewServer(radiancefake.New())
			t.Cleanup(upstream.Close)
			db, a := dreamtest.ScreenStore(t)
			if err := library.Migrate(ctx, db); err != nil {
				t.Fatal(err)
			}
			g := dreamtest.Shelf{T: t, DB: db, A: a}
			g.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version,reviewed_at)
				VALUES (0,'models',?1,?1,'',json_object('kind','image','uncensoredVersion',?2),0,1,1)`, own, version)
			if c.never != "" {
				if err := db.Write(ctx, func(tx *sql.Tx) error {
					_, err := preferences.Edit(ctx, tx, a.ID, preferences.PreferenceEdit{Dislikes: &taste.Side{Refs: []taste.Ref{{Kind: "models", ID: c.never, Never: true}}}})
					return err
				}); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := db.Settings.PatchPreferences(ctx, a.ID, settings.Preferences{WorkOverrides: c.prefs}); err != nil {
				t.Fatal(err)
			}
			a.Access.Features = map[string]bool{"uncensoredModels": true}
			db.Models.SetRoles(models.Roles{ImageFast: own})
			client := radiance.New(upstream.URL, "")
			s := New(&core.Service{Services: plugin.Services{Store: db, Radiance: client, Core: dreamtest.Tasted(db, client), Enabled: func(string) bool { return true },
				Queue: queue.New(ctx, db, nil, nil, provider.Radiance(db, nil, client, 0))},
				ReadModels: func(context.Context) ([]models.DreamModel, error) {
					return []models.DreamModel{{ID: own, On: &yes}, {ID: version, On: &yes}}, nil
				}})
			if maker, err := s.characterMaker(ctx, a, snapshot{}, "", time.Now()); err != nil || maker.model != c.want {
				t.Errorf("made on %q, want %q: %v", maker.model, c.want, err)
			}
		})
	}
}
