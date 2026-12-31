package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/signin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// streamStart is where a stream resumes from.
type streamStart struct {
	Last  string `json:"-" header:"Last-Event-ID"`
	Since string `json:"-" query:"since"`
	Age   string `json:"-" query:"age"`
	// Account is the page's, which signin's check reads.
	Account string `json:"-" query:"studio-account"`
}

func (a API) stream(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	if r.Method == http.MethodHead {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	ctx := r.Context()
	session := signin.SessionOf(ctx)
	controller := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")

	// EventSource resends Last-Event-ID on its own reconnects; a new EventSource can only say where
	// it left off in its URL, which the header overrides once it has moved on.
	last := r.Header.Get("Last-Event-ID")
	if last == "" {
		last = r.URL.Query().Get("since")
	}
	cursor, replay, live, done, unsubscribe := a.Events.Subscribe(account.ID, session.Key, last)
	defer unsubscribe()
	// A page's first stream has no cursor, only how long ago (`age`, in ms) it began reading; a
	// change since then may be in none of its reads, so it rereads them.
	if age, err := strconv.Atoi(r.URL.Query().Get("age")); last == "" && err == nil &&
		a.Events.PublishedSince(account.ID, time.Now().Add(-time.Duration(age)*time.Millisecond)) {
		replay = []events.Event{{ID: cursor, Type: events.Reset.Name(), Data: []byte("{}")}}
	}
	write := func(ev events.Event) error {
		select {
		case <-done:
			return context.Canceled
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		_ = controller.SetWriteDeadline(time.Now().Add(2 * time.Second))
		defer controller.SetWriteDeadline(time.Time{})
		// A keepalive carries no ID, so it leaves EventSource's last ID alone.
		if ev.ID == "" {
			if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, ev.Data); err != nil {
				return err
			}
		} else if _, err := fmt.Fprintf(w, "id: %s\nevent: %s\ndata: %s\n\n", ev.ID, ev.Type, ev.Data); err != nil {
			return err
		}
		return controller.Flush()
	}
	if _, err := fmt.Fprint(w, "retry: 3000\n\n"); err != nil {
		return
	}
	for _, ev := range replay {
		if err := write(ev); err != nil {
			return
		}
	}
	if err := write(events.Event{ID: cursor, Type: events.Heartbeat.Name(), Data: []byte("{}")}); err != nil {
		return
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-done:
			return
		case ev := <-live:
			if err := write(ev); err != nil {
				return
			}
		case <-heartbeat.C:
			if !a.Auth.Active(ctx, session) || write(events.Event{Type: events.Heartbeat.Name(), Data: []byte("{}")}) != nil {
				return
			}
		}
	}
}
