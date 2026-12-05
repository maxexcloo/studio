package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/events"
)

func (a API) stream(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if r.Method == http.MethodHead {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	ctx := r.Context()
	controller := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")

	cursor, replay, live, done, unsubscribe := a.Events.Subscribe(session.Account.ID, session.Key, r.Header.Get("Last-Event-ID"))
	defer unsubscribe()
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
		if ev.Type == "" {
			if _, err := fmt.Fprint(w, ": heartbeat\n\n"); err != nil {
				return err
			}
		} else if _, err := fmt.Fprintf(w, "id: %s\nevent: %s\ndata: %s\n\n", ev.ID, ev.Type, ev.Data); err != nil {
			return err
		}
		return controller.Flush()
	}
	for _, ev := range replay {
		if err := write(ev); err != nil {
			return
		}
	}
	if err := write(events.Event{ID: cursor, Type: "heartbeat", Data: []byte("{}")}); err != nil {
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
			if !a.Auth.Active(ctx, session) || write(events.Event{}) != nil {
				return
			}
		}
	}
}
