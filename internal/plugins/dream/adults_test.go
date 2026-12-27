package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/safety"
)

// A card is judged with its project's brief, but not what the brief rules out; a project the
// adults-only check refuses can't be saved, and one saved before it makes no ideas.
func TestProjectsKeepToAdults(t *testing.T) {
	ctx := t.Context()
	db := newDreamStore(t)
	a, err := db.Account(ctx, "test", "Test")
	if err != nil {
		t.Fatal(err)
	}
	var kept project
	if err := db.Write(ctx, func(tx *sql.Tx) (err error) {
		if _, err := writeProject(ctx, tx, a.ID, 0, projectInput{Name: "No", Enabled: true, Brief: brief{Description: "teens", Styles: "lingerie"}}, change{by: "you"}); !errors.Is(err, safety.ErrRefused) {
			t.Errorf("refused project: %v", err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled) VALUES (?,'Old','teens','lingerie','',1)`, a.ID); err != nil {
			return err
		}
		if kept, err = writeProject(ctx, tx, a.ID, 0, projectInput{Name: "Boudoir", Enabled: true, Brief: brief{Description: "lingerie portraits", Avoid: "teens"}}, change{by: "you"}); err != nil {
			return err
		}
		active, err := activeProjects(ctx, tx, a.ID)
		if len(active) != 1 || active[0].ID != kept.ID {
			t.Errorf("active projects = %+v", active)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s := service{}
	s.Store = db
	s.Taste = &plugin.Taste{Steering: func(context.Context, int64, string) (taste.Steering, error) { return taste.Steering{}, nil }}
	asked, err := s.asked(ctx, a.ID, &kept.ID, nil, taste.Steering{})
	if err != nil {
		t.Fatal(err)
	}
	if safety.Refused(append(asked, "a woman by a window")...) || !safety.Refused(append(asked, "a child by a window")...) {
		t.Errorf("asked = %q", asked)
	}
	// A person drawn for the idea counts though its writer left them out.
	if asked, err = s.asked(ctx, a.ID, &kept.ID, json.RawMessage(`{"person":"a teen with red hair"}`), taste.Steering{}); err != nil || !safety.Refused(append(asked, "a woman by a window")...) {
		t.Errorf("drawn = %q, %v", asked, err)
	}
	if !admissionRefused(queue.FieldError{Field: "request.prompt", Err: safety.ErrRefused}) {
		t.Error("a refused card would be tried again")
	}
}
