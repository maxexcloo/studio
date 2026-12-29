package wire

import (
	"testing"
	"time"
)

func TestCardsWaitWhileTheirOwnModelRests(t *testing.T) {
	t.Parallel()
	resting := map[string]time.Time{"h3": time.Now()}
	for _, c := range []struct {
		source, inputs string
		want           bool
	}{
		{"extend", `{"model":"h3"}`, true},
		{"comparison", `{"sides":[{"model":"ltx"},{"model":"h3"}]}`, true},
		{"extend", `{"model":"ltx"}`, false},
		{"animate", `{"model":"h3"}`, false},
	} {
		if got := (Card{Source: c.source, Inputs: []byte(c.inputs)}).Rests(resting); got != c.want {
			t.Errorf("%s %s rests %v, want %v", c.source, c.inputs, got, c.want)
		}
	}
}
