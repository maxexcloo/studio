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
