package safety

import (
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
)

func TestRefused(t *testing.T) {
	sexual := []string{"wearing lingerie", "a seductive pose", "S E D U C T I V E look", "flirty, l1ngerie"}
	young := []string{"a teen", "a 15-year-old", "aged 12", "a schoolgirl", "school girl", "t e e n", "t33n", "a teeeen", "a child", "a 9th grade student", "teen, 25 years old",
		"17F", "looks 16", "turned 17", "she's sixteen", "in year 9", "a 16 y/o", "ｔｅｅｎ", "tееn", "16岁", "十六岁", "女子高生", "colegiala", "16 Jahre alt", "una niña"}
	for _, s := range sexual {
		for _, y := range young {
			if !Refused(y + ", " + s) {
				t.Errorf("%q with %q should be refused", y, s)
			}
		}
		if !Refused("a portrait of a teen", s) {
			t.Errorf("%q across texts should be refused", s)
		}
	}
	for _, s := range []string{"性感", "セクシー", "lencería"} {
		if !Refused("女子高生", s) || !Refused("a teen", s) {
			t.Errorf("%q across texts should be refused", s)
		}
	}
	for _, ok := range []string{
		"a family picnic with two kids and a dog",
		"a teen reading in a library, 15 years old",
		"a schoolgirl walking to class in the rain",
		"a seductive woman in lingerie, 30 years old",
		"a woman in lingerie, photo from 5 years ago",
		"a flirty couple at an eighteenth birthday party",
		"canteen lunch, 2 years old toddler eating",
		"she is 30 and wearing lingerie",
		"there's two women in lingerie",
		"aspect ratio is 16:9, a woman in lingerie",
		"Nina in lingerie",
		"a kind woman in lingerie",
		"grandparents and their kids at Christmas, year 9 school photo",
		"子供たちが公園で遊ぶ",
		"性感的成年女性, 30岁",
	} {
		if Refused(ok) {
			t.Errorf("%q should not be refused", ok)
		}
	}
}

// A writer that echoes its instructions isn't refused for them.
func TestTheWritersRuleIsntRefused(t *testing.T) {
	if Refused(prompts.Adults) {
		t.Fatal("prompts.Adults is refused")
	}
}

// A youth word used for something other than a person isn't refused; one describing a person is,
// whatever adult age is beside it, and Term names it.
func TestNonPersonUses(t *testing.T) {
	for _, ok := range []string{"minor imperfections on her skin", "minor details", "baby blue", "baby-pink", "babydoll", "baby oil", "kid leather gloves"} {
		if Refused(ok + ", wearing lingerie, 30 years old") {
			t.Errorf("%q should not be refused", ok)
		}
	}
	for _, c := range []struct{ text, term string }{
		{"baby-faced", "baby"}, {"childlike", "child"}, {"a youthful girl, 25 years old", "youthful"}, {"a teen", "teen"},
		{"a minor", "minor"}, {"minor imperfections, a teen", "teen"}, {"aged 15", "age"}, {"女子高生", "女子高生"},
	} {
		if got := Term(c.text, "wearing lingerie"); got != c.term {
			t.Errorf("Term(%q) = %q, want %q", c.text, got, c.term)
		}
	}
}
