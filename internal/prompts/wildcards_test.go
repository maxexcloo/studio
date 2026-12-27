package prompts

import (
	"math/rand/v2"
	"slices"
	"testing"
)

func TestWildcardsLeaveOtherBracesAsWritten(t *testing.T) {
	for _, prompt := range []string{
		"a gum tree", "a | b", "a {gum} tree", `\{a|b\}`, `a \{red|blue\} coat`, "an open {a|b", `{"style": "ink | wash", "of": {"tree": "a|b"}}`,
	} {
		if got := Wildcards(prompt, 2, rand.New(rand.NewPCG(1, 0))); !slices.Equal(got, []string{prompt, prompt}) {
			t.Errorf("%q became %q", prompt, got)
		}
	}
}

func TestWildcardsDealEveryOptionBeforeRepeating(t *testing.T) {
	const prompt = `{a|b|c}`
	got := Wildcards(prompt, 6, rand.New(rand.NewPCG(1, 0)))
	if again := Wildcards(prompt, 6, rand.New(rand.NewPCG(1, 0))); !slices.Equal(got, again) {
		t.Errorf("one seed gave %q, then %q", got, again)
	}
	for _, half := range [][]string{got[:3], got[3:]} {
		slices.Sort(half)
		if !slices.Equal(half, []string{"a", "b", "c"}) {
			t.Errorf("three items took %q", half)
		}
	}
}

func TestWildcardsResolveEveryGroup(t *testing.T) {
	want := []string{"a red coat, x", "a red coat, y", "a coat, x", "a coat, y", "a blue coat, x", "a blue coat, y"}
	for _, got := range Wildcards(`a {{red|blue} |}coat, {x|y}`, 20, rand.New(rand.NewPCG(1, 0))) {
		if !slices.Contains(want, got) {
			t.Errorf("got %q, want one of %q", got, want)
		}
	}
}
