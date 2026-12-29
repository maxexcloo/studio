package proposals

import (
	"database/sql"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

// Dream drafts a brief edit from a project's liked results and a project from a chat with liked
// results; accepting that project attaches the chat.
func TestDraftsFromKeptResultsAndALikedChat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	services, a, _ := dreamtest.FakeChat(t, "resident",
		`{"field":"styles","text":"long exposure","why":"They share long exposures"}`,
		`{"name":"Harbour Nights","description":"a working harbour after dark","styles":"sodium light","scope":"Fixed: harbours at night; open: boats, weather, people","examples":["a trawler unloading under floodlights","rain on an empty quay","a crane against the stars","fishers mending nets by lamplight","fog rolling over moored boats"],"why":"From the chat"}`)
	s := New(&core.Service{Services: services})
	s.Enabled = func(name string) bool { return name == "chat" }
	s.Publish = func(int64, string, any) error { return nil }
	s.Scheduler = core.NewScheduler()
	s.Core = domains.New(domains.Offers{Chats: domainstest.Chats{Kept: []domains.Conversation{{ID: "c1", Title: "Harbour Light"}}}})
	var project wire.Project
	err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		now := time.Now().UnixMilli()
		if project, err = projects.WriteProject(ctx, tx, a.ID, 0, wire.ProjectInput{Name: "Reef", Enabled: true, Brief: wire.Brief{Description: "a moonlit reef"}}, projects.Change{By: "you"}); err != nil {
			return err
		}
		for i := range 4 {
			if _, err = tx.ExecContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,origin_ref,verdict)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',?,'chat','c1','star')`, a.ID, fmt.Sprint("a quay at night ", i), now); err != nil {
				return err
			}
		}
		for i := range keptLeast {
			var media, card int64
			if err = tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,'image','x',1,1,0,'image/png',?,'m',?) RETURNING id`, a.ID, fmt.Sprint("a reef, long exposure ", i), now).Scan(&media); err != nil {
				return err
			}
			if err = tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,decided_at,decided_by,project_id)
				VALUES (?,'single','image','decided','reef','x',?,?,'you',?) RETURNING id`, a.ID, now, now, project.ID).Scan(&card); err != nil {
				return err
			}
			if _, err = tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,choice) VALUES (?,?,'like')`, card, media); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	drafted, err := s.drafts(ctx, a)
	if err != nil || len(drafted) != 2 {
		t.Fatalf("drafts: %+v, %v", drafted, err)
	}
	edit, made := drafted[0], drafted[1]
	if !strings.HasPrefix(edit.Key, "kept:") || edit.Draft.Brief.Styles != "long exposure" || len(edit.Evidence) != keptLeast {
		t.Fatalf("the liked results should propose a brief edit: %+v", edit)
	}
	if made.Key != "chat:c1" || made.Kind != "project" || made.Title != "Harbour Nights" || len(made.Evidence) != 4 || len(made.Examples) != 5 {
		t.Fatalf("the liked chat should propose a project: %+v", made)
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		made, _, err = addProposal(ctx, tx, a.ID, made)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequestWithContext(ctx, "PUT", "/inbox/1/decision", strings.NewReader(`{"action":"accept"}`))
	r.SetPathValue("id", fmt.Sprint(made.ID))
	w := httptest.NewRecorder()
	plugin.Handle(s.DecideProposal).Serve(w, r, a)
	var attached string
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT p.name FROM dream_chats d JOIN dream_projects p ON p.id=d.project_id WHERE d.chat_id='c1'`).Scan(&attached)
	}); err != nil || attached != "Harbour Nights" {
		t.Fatalf("accepting should attach the chat to the new project: %d %s, %q, %v", w.Code, w.Body, attached, err)
	}
}
