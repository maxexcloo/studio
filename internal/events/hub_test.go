package events

import (
	"reflect"
	"testing"
)

func TestReplayAndConcurrentConnections(t *testing.T) {
	h := New()
	_, _, firstTab, firstDone, leave := h.Subscribe(1, "one", "")
	defer leave()
	h.Publish(1, "first", 123)
	first := <-firstTab
	for range replayCount + 1 {
		h.Publish(2, "private", 456)
	}
	h.Publish(1, "second", 789)
	h.Publish(1, "third", 0)
	<-firstTab
	<-firstTab

	_, replay, secondTab, secondDone, leaveSecond := h.Subscribe(1, "one", first.ID)
	defer leaveSecond()
	_, _, otherSession, otherDone, leaveOther := h.Subscribe(1, "two", "")
	defer leaveOther()
	var types []string
	for _, e := range replay {
		types = append(types, e.Type)
	}
	if !reflect.DeepEqual(types, []string{"second", "third"}) {
		t.Fatalf("unexpected replay: %v", types)
	}
	h.Publish(1, "fourth", true)
	for _, connection := range []<-chan Event{firstTab, secondTab, otherSession} {
		select {
		case e := <-connection:
			if e.Type != "fourth" {
				t.Fatalf("unexpected live event: %+v", e)
			}
		default:
			t.Fatal("expected event on every connection")
		}
	}
	_, reset, _, _, other := h.Subscribe(2, "other-account", first.ID)
	defer other()
	if len(reset) != 1 || reset[0].Type != "reset" || reset[0].ID == "" {
		t.Fatalf("unexpected reset: %+v", reset)
	}
	h.Disconnect("one")
	for _, done := range []<-chan struct{}{firstDone, secondDone} {
		select {
		case <-done:
		default:
			t.Fatal("logout left a connection using the same session")
		}
	}
	select {
	case <-otherDone:
		t.Fatal("logout closed a different session")
	default:
	}
}

type progress struct{ done bool }

func (p progress) Last() bool { return p.done }

// Text written as it streams, and other progress, leaves the events a stream resumes from alone, and
// isn't even encoded while nobody watches; how something ended is replayed.
func TestProgressLeavesTheReplayAlone(t *testing.T) {
	h := New()
	_, _, _, _, leave := h.Subscribe(1, "one", "")
	leave()
	h.Publish(1, "job.done", 1)
	cursor, _, live, _, leave := h.Subscribe(1, "one", "")
	h.Publish(1, "media.created", 2)
	<-live
	flood := func() {
		for range 3 * replayCount {
			for kind := range liveOnly {
				// Nothing encodes a channel, so an attempt to would fail.
				if err := h.Publish(1, kind, make(chan int)); err != nil {
					t.Fatalf("%s was encoded for nobody: %v", kind, err)
				}
			}
		}
	}
	leave()
	flood()
	h.Publish(1, "library.download", progress{})
	h.Publish(1, "library.download", progress{true})
	_, replay, live, _, leave := h.Subscribe(1, "one", cursor)
	defer leave()
	if len(replay) != 2 || replay[0].Type != "media.created" || replay[1].Type != "library.download" {
		t.Fatalf("replayed %v", replay)
	}
	h.Publish(1, "chat.delta", "g'day")
	if ev := <-live; ev.Type != "chat.delta" || ev.ID != replay[1].ID {
		t.Fatalf("the open stream got %+v", ev)
	}
}
