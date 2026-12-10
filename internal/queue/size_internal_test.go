package queue

import "testing"

func TestVideoAspectFollowsItsPicture(t *testing.T) {
	if got := aspectOf(832, 1248); got != "2:3" {
		t.Fatalf("a portrait picture should ask for a portrait clip: %s", got)
	}
}
