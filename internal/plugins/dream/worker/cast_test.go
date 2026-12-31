package worker

import (
	"database/sql"
	"slices"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/store/settings"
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
		work   settings.WorkDefaults
		chosen string
		among  []string
	}{
		"nothing chosen":              {settings.WorkDefaults{ImageModelFast: "quick"}, "", models},
		"a model":                     {settings.WorkDefaults{ImageModel: "slow"}, "slow", models},
		"a class":                     {settings.WorkDefaults{ImageModel: settings.SpeedQuality}, "", models[1:]},
		"a class with Studio's model": {settings.WorkDefaults{ImageModel: settings.SpeedQuality, ImageModelQuality: "slower"}, "slower", models},
	} {
		if chosen, among := characterModels(test.work, models, speed); chosen != test.chosen || !slices.Equal(among, test.among) {
			t.Errorf("%s: %q among %v, want %q among %v", name, chosen, among, test.chosen, test.among)
		}
	}
}
