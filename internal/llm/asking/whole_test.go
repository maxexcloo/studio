package asking

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
)

// A Radiance reply nobody watches that was cut short is asked for again once with twice the room, as text or of a
// picture. A watched one, and one left uncapped, are not.
func TestACutReplyIsAskedForAgain(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		whole int
		caps  []int
		err   error
	}{"whole at once": {1, []int{300}, nil}, "whole then": {2, []int{300, 600}, nil}, "never": {9, []int{300, 600}, ErrCutShort}} {
		var caps []int
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var body struct {
				Max int `json:"max_completion_tokens"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			caps = append(caps, body.Max)
			finish := "length"
			if len(caps) >= c.whole {
				finish = "stop"
			}
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Half\"},\"finish_reason\":%q}]}\n\ndata: [DONE]\n\n", finish)
		}))
		client, ctx, messages := radiance.New(server.URL, ""), WithJob(t.Context(), "run-name"), []radiance.ChatMessage{{Role: "user", Content: "Hi"}}
		for way, ask := range map[string]func() error{
			"text":    func() error { _, err := Ask(ctx, client, "m", messages, nil, nil); return err },
			"picture": func() error { _, err := See(ctx, client, "m", "Look.", nil); return err },
		} {
			caps = nil
			if err := ask(); !errors.Is(err, c.err) || !slices.Equal(caps, c.caps) {
				t.Errorf("%s, %s: %v, capped at %v", name, way, err, caps)
			}
		}
		caps = nil
		if reply, err := Ask(ctx, client, "m", messages, nil, func(string) {}); err != nil || reply.Content != "Half" || len(caps) != 1 {
			t.Errorf("%s, watched: %q %v, asked %d times", name, reply.Content, err, len(caps))
		}
		server.Close()
	}
}

func TestACutReplyIsLeftWhereTimeIsShort(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		for left, want := range map[time.Duration]int{15 * time.Second: 1, 25 * time.Second: 2} {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second+left)
			asked := 0
			_, err := Whole(ctx, "m", func(context.Context) (string, error) {
				asked++
				time.Sleep(10 * time.Second)
				return "", ErrCutShort
			})
			cancel()
			if asked != want || !errors.Is(err, ErrCutShort) {
				t.Errorf("with %v left: asked %d times, %v", left, asked, err)
			}
		}
	})
}
