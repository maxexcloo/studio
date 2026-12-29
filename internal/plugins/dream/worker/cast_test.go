package worker

import (
	"database/sql"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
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
