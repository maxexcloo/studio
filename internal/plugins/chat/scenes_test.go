package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// A plan asks for spare ideas and counts what it leaves out. Each picture keeps the choices its idea
// was suggested with, and one with a spare idea or none takes those left over.
func TestPlanChoosesAmongSpareIdeas(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		reply, ideas, looks   []string
		given, dropped, spare int
	}{
		"a spare in place of a like one": {[]string{"a beagle digs on a beach", "a beagle runs on a beach", "a husky pulls a sled", "", "a corgi naps by a stove"},
			[]string{"a beagle digs on a beach", "a husky pulls a sled", "a corgi naps by a stove"}, []string{"0", "2", "1"}, 5, 1, 1},
		"too few":      {[]string{"", "a husky pulls a sled"}, []string{"a husky pulls a sled", "", ""}, []string{"1", "0", "2"}, 2, 1, 0},
		"far too many": {slices.Repeat([]string{"a husky pulls a sled"}, 20), []string{"a husky pulls a sled", "", ""}, []string{"0", "1", "2"}, 20, 4, 0},
	} {
		s, a, _ := uncensoredChat(t, true, true, nil)
		s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
			out, _ := json.Marshal(map[string][]string{"ideas": test.reply})
			return radiance.ChatMessage{Role: "assistant", Content: string(out)}, nil
		}
		brief := sceneBrief{request: "Dogs", unwanted: func(string) string { return "" }, open: []prompts.Open{{Look: "0"}, {Look: "1"}, {Look: "2"}}}
		plan, err := s.ideas(t.Context(), a, "cloud/talker", brief)
		if err != nil {
			t.Fatal(err)
		}
		var looks []string
		for _, open := range plan.open {
			looks = append(looks, open.Look)
		}
		if !slices.Equal(plan.ideas, test.ideas) || !slices.Equal(looks, test.looks) {
			t.Errorf("%s: planned %q with %s", name, plan.ideas, strings.Join(looks, ", "))
		}
		if plan.given != test.given || plan.dropped != test.dropped || plan.spare != test.spare {
			t.Errorf("%s: %d given, %d dropped, %d spare", name, plan.given, plan.dropped, plan.spare)
		}
	}
	for n, want := range map[int]int{2: 2, 3: 2, 6: 3, 8: 4, 100: mostSpares} {
		if got := spareIdeas(n); got != want {
			t.Errorf("%d pictures have %d spare ideas, want %d", n, got, want)
		}
	}
}
