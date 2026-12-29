package review

import (
	"math"
	"testing"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
)

func TestVerdictChoices(t *testing.T) {
	t.Parallel()
	ids := []int64{1, 2, 3}
	for _, test := range []struct {
		vote wire.Feedback
		want map[int64]string
	}{
		{wire.Feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "like", 3: "pass"}}, map[int64]string{1: "keep", 2: "like", 3: "pass"}},
		{wire.Feedback{Action: "winner", WinnerID: 2}, map[int64]string{1: "pass", 2: "keep", 3: "pass"}},
		{wire.Feedback{Action: "dislike", Reason: "similar"}, map[int64]string{1: "pass", 2: "pass", 3: "pass"}},
	} {
		got, err := choicesOf(test.vote, ids)
		if err != nil {
			t.Fatal(err)
		}
		for id, verdict := range test.want {
			if got[id].verdict != verdict {
				t.Errorf("%+v: member %d is %s, want %s", test.vote, id, got[id].verdict, verdict)
			}
		}
		if test.vote.Reason == "similar" && got[1].weight != 0 {
			t.Error("a Too Similar pass should not weigh on taste")
		}
	}
	for _, test := range []struct {
		vote   wire.Feedback
		weight float64
	}{
		{wire.Feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "pass", 3: "pass"}}, 0},
		{wire.Feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "pass", 3: "pass"}, Reason: "taste"}, passWeight / 3},
		{wire.Feedback{Action: "members", Members: map[int64]string{1: "keep", 2: "dislike", 3: "pass"}}, passWeight / 3},
		{wire.Feedback{Action: "neither", Reason: "glitch"}, 0},
		{wire.Feedback{Action: "neither"}, -1.0 / 3},
	} {
		got, err := choicesOf(test.vote, ids)
		if err != nil {
			t.Fatal(err)
		}
		if math.Abs(got[2].weight-test.weight) > 1e-9 {
			t.Errorf("%+v: a passed member weighs %v, want %v", test.vote, got[2].weight, test.weight)
		}
	}
	for _, bad := range []wire.Feedback{
		{Action: "members", Members: map[int64]string{1: "keep"}},
		{Action: "members", Members: map[int64]string{1: "keep", 2: "keep", 9: "keep"}},
		{Action: "members", Members: map[int64]string{1: "keep", 2: "keep", 3: "maybe"}},
		{Action: "keep", Reason: "taste"},
		{Action: "dislike", Reason: "bored"},
		{Action: "winner", WinnerID: 9},
	} {
		if _, err := choicesOf(bad, ids); err == nil {
			t.Errorf("%+v should be refused", bad)
		}
	}
}
