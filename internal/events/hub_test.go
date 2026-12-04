package events

import (
	"reflect"
	"testing"
)

func TestReplayAndSessionReplacement(t *testing.T) {
	h := New()
	_, accountOne, disconnected, leave := h.Subscribe(1, "one", "")
	defer leave()
	h.Publish(1, "first", 123)
	first := <-accountOne
	h.Publish(2, "private", 456)
	h.Publish(1, "second", 789)
	h.Publish(1, "third", 0)

	replay, live, _, replace := h.Subscribe(1, "one", first.ID)
	defer replace()
	select {
	case <-disconnected:
	default:
		t.Fatal("old event stream remained connected")
	}
	var types []string
	for _, e := range replay {
		types = append(types, e.Type)
	}
	if !reflect.DeepEqual(types, []string{"second", "third"}) {
		t.Fatalf("unexpected replay: %v", types)
	}
	h.Publish(1, "fourth", true)
	if e := <-live; e.Type != "fourth" {
		t.Fatalf("unexpected live event: %+v", e)
	}
	reset, _, _, other := h.Subscribe(2, "other", first.ID)
	defer other()
	if len(reset) != 1 || reset[0].Type != "reset" || reset[0].ID != "" {
		t.Fatalf("unexpected reset: %+v", reset)
	}
}
