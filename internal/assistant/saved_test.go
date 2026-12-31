package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// menuWriter is a service whose writer answers with write, a picture to suggest for, and the
// next-steps events it published.
func menuWriter(t *testing.T, write func(context.Context) (string, error)) (*Service, accounts.Account, items.Media, chan nextStepsWritten) {
	t.Helper()
	s, a, _ := replying(t)
	a.Access.Features["promptAssistant"] = true
	item := fromChat(t, s, a, func() []string { return chatLines })
	s.Assistant = &choosing.Assistant{Model: "cloud/talker", CloudChat: func(ctx context.Context, _ string, _ []radiance.ChatMessage) (string, error) {
		return write(ctx)
	}}
	events := make(chan nextStepsWritten, 8)
	s.Publish = func(_ int64, _ string, payload any) error {
		if written, ok := payload.(nextStepsWritten); ok {
			events <- written
		}
		return nil
	}
	return s, a, item, events
}

// opened is what the viewer's menu for an item is answered with.
func opened(t *testing.T, s *Service, a accounts.Account, item items.Media, mode rewriting.Action, want int) Draft {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/?mode="+string(mode), nil)
	r.SetPathValue("id", fmt.Sprint(item.ID))
	w := httptest.NewRecorder()
	s.ServeNextSteps(w, r, a)
	var draft Draft
	if err := json.Unmarshal(w.Body.Bytes(), &draft); err != nil || w.Code != want {
		t.Fatalf("answered %d %s, want %d", w.Code, w.Body, want)
	}
	return draft
}

func savedRows(t *testing.T, s *Service, item items.Media) (n int) {
	t.Helper()
	if err := s.Store.Read(t.Context(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(t.Context(), "SELECT count(*) FROM media_suggestions WHERE media_id=?", item.ID).Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

const (
	fogReply    = `{"steps":[{"label":"Add Fog","brief":"Low sea mist","request":"Roll low sea mist around the lamp room."}]}`
	motionReply = `{"motion":[{"approach":"action","label":"Step Through","brief":"Pushes open door","beats":["She pushes the door open.","A gust sweeps leaves inside."],"camera":"The camera follows her out."}]}`
)

func TestSuggestionsOutliveARestartAndGoWithTheirItem(t *testing.T) {
	t.Parallel()
	var asked atomic.Int32
	reply := fogReply
	s, a, item, events := menuWriter(t, func(context.Context) (string, error) {
		asked.Add(1)
		return reply, nil
	})
	opened(t, s, a, item, rewriting.ActionEdit, 202)
	first := <-events
	s.wg.Wait()
	reply = motionReply
	opened(t, s, a, item, rewriting.ActionAnimate, 202)
	moving := <-events
	s.wg.Wait()
	if len(first.Steps) != 1 || len(moving.Motion) != 1 {
		t.Fatalf("written %+v and %+v", first, moving)
	}

	calls := asked.Load()
	again := New(s.Services)
	if got := opened(t, again, a, item, rewriting.ActionEdit, 200); got.Steps[0].Label != "Add Fog" || got.Steps[0].Request != first.Steps[0].Request {
		t.Errorf("after a restart the menu holds %+v, want %+v", got, first)
	}
	if got := opened(t, again, a, item, rewriting.ActionAnimate, 200); got.Motion[0].Request != moving.Motion[0].Request {
		t.Errorf("after a restart Animate holds %+v, want %+v", got, moving)
	}
	if asked.Load() != calls {
		t.Error("saved suggestions were written again")
	}
	key := savedKey{account: a.ID, media: item.ID, mode: rewriting.ActionAnimate}
	was, _ := s.saved.get(key)
	if is, _ := again.saved.get(key); !reflect.DeepEqual(is, was) {
		t.Errorf("the saved set changed over a restart: %+v, want %+v", is, was)
	}

	// Its chat's direction changing has them written again.
	changed := New(s.Services)
	changed.Core = domains.New(domains.Offers{Chats: domainstest.Chats{Traces: func(_, _ items.Media) []string {
		return []string{"Chat direction: Summer now."}
	}}})
	reply = fogReply
	opened(t, changed, a, item, rewriting.ActionEdit, 202)
	<-events
	changed.wg.Wait()

	if n := savedRows(t, s, item); n != 2 {
		t.Fatalf("%d rows saved, want one for each menu", n)
	}
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), "DELETE FROM media WHERE id=?", item.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if n := savedRows(t, s, item); n != 0 {
		t.Errorf("%d rows outlived their item", n)
	}
}

func TestARefreshFinishesAfterItsCallerLeaves(t *testing.T) {
	t.Parallel()
	started, release := make(chan struct{}), make(chan struct{})
	var asked atomic.Int32
	s, a, item, events := menuWriter(t, func(ctx context.Context) (string, error) {
		asked.Add(1)
		close(started)
		select {
		case <-release:
			return fogReply, nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	})
	ctx, leave := context.WithCancel(t.Context())
	left := make(chan error, 1)
	go func() {
		_, err := s.nextSteps(ctx, a, Input{MediaID: item.ID, Mode: rewriting.ActionEdit})
		left <- err
	}()
	<-started
	leave()
	if err := <-left; !errors.Is(err, context.Canceled) {
		t.Fatalf("the caller that left got %v", err)
	}
	// Coming back before it is done waits for it rather than writing another.
	opened(t, s, a, item, rewriting.ActionEdit, 202)
	close(release)
	written := <-events
	s.wg.Wait()
	if written.MediaID != item.ID || written.Mode != "edit" || len(written.Steps) != 1 || written.Error != "" {
		t.Errorf("the event brought %+v", written)
	}
	if got := opened(t, New(s.Services), a, item, rewriting.ActionEdit, 200); got.Steps[0].Label != "Add Fog" || asked.Load() != 1 {
		t.Errorf("saved %+v after %d asks, want the refresh's alone", got, asked.Load())
	}
}

// A failed refresh leaves the menu what it held, and tells only a menu that was waiting.
func TestAFailedRefreshKeepsWhatWasSaved(t *testing.T) {
	t.Parallel()
	var broken atomic.Bool
	s, a, item, events := menuWriter(t, func(context.Context) (string, error) {
		if broken.Load() {
			return "", errors.New("broken")
		}
		return fogReply, nil
	})
	refresh := Input{MediaID: item.ID, Mode: rewriting.ActionEdit}
	if draft, err := s.nextSteps(t.Context(), a, refresh); err != nil || len(draft.Steps) != 1 {
		t.Fatalf("a caller that waits got %+v, %v", draft, err)
	}
	<-events
	broken.Store(true)
	if _, err := s.nextSteps(t.Context(), a, refresh); err == nil {
		t.Fatal("the failure wasn't said")
	}
	s.wg.Wait()
	if len(events) != 0 {
		t.Errorf("the failure replaced the menu's suggestions: %+v", <-events)
	}
	opened(t, s, a, item, rewriting.ActionEdit, 200)
}

// An older write that ends late neither saves over a refresh nor takes its waiting menus.
func TestARefreshOvertakesAnOlderWrite(t *testing.T) {
	t.Parallel()
	s, a, item, _ := menuWriter(t, func(context.Context) (string, error) { return fogReply, nil })
	key := savedKey{account: a.ID, media: item.ID, mode: rewriting.ActionEdit}
	older, _ := s.saved.start(key)
	newer := s.saved.restart(key)
	s.keep(t.Context(), key, Draft{Steps: []suggesting.Step{{Label: "New"}}}, newer, 1)
	s.keep(t.Context(), key, Draft{Steps: []suggesting.Step{{Label: "Old"}}}, older, 1)
	if latest, wanted := s.saved.finish(key, older); latest || wanted {
		t.Errorf("the older write counted: latest %t, wanted %t", latest, wanted)
	}
	if latest, wanted := s.saved.finish(key, newer); !latest || !wanted {
		t.Errorf("the refresh lost its menus: latest %t, wanted %t", latest, wanted)
	}
	again := New(s.Services)
	again.recall(t.Context(), key)
	if got, _ := again.saved.get(key); len(got.Steps) != 1 || got.Steps[0].Label != "New" {
		t.Errorf("saved %+v, want the refresh's", got)
	}
}
