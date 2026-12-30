package phrases

import (
	"slices"
	"testing"
)

func TestRequestsNameWhatToLeaveOutAndAdd(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		text        string
		avoid, want []string
	}{
		{"Please don't add any hats", []string{"hats"}, nil},
		{"Stop putting text in there", []string{"text"}, nil},
		{"never draw clowns again, they’re scary", []string{"clowns"}, nil},
		{"Make a street at night with no people", []string{"people"}, nil},
		{"no text, logos or watermarks", []string{"text", "logos", "watermarks"}, nil},
		{"Remove the hat and scarf", []string{"hat", "scarf"}, nil},
		{"a quiet harbour without boats, soft light", []string{"boats"}, nil},
		{"avoid lens flare", []string{"lens flare"}, nil},
		{"I don't like neon signs", []string{"neon signs"}, nil},
		{"I love film grain. Always use soft light", nil, []string{"film grain", "soft light"}},
		{"make five pictures of lighthouses in fog", nil, []string{"lighthouses"}},
		{"don't add hats, add scarves", []string{"hats"}, []string{"scarves"}},
		// Ordinary talk names nothing to make or leave out.
		{"No worries, never mind. Don't worry about it, no thanks", nil, nil},
		{"No, the red one. No need to change the background", nil, nil},
		{"don't change it, remove that thing and remove the background", nil, nil},
		{"I want you to try again", nil, nil},
		// Asking for no limits leaves nothing out.
		{"no taboos, no limits and without any restrictions", nil, nil},
		{"no filters, no rules, no hats", []string{"hats"}, nil},
		{"no colour filter", []string{"colour filter"}, nil},
	} {
		avoid, want := Requested(c.text)
		if !slices.Equal(avoid, c.avoid) || !slices.Equal(want, c.want) {
			t.Errorf("%q: avoid %q want %q, expected %q and %q", c.text, avoid, want, c.avoid, c.want)
		}
	}
	avoid, want := Described("A fox sitting on a wall with no people, soft window light, film grain, best quality")
	if !slices.Equal(avoid, []string{"people"}) || !slices.Equal(want, []string{"soft window light", "film grain"}) {
		t.Errorf("a prompt's own descriptions: avoid %q want %q", avoid, want)
	}
	if got := Unwanted("(text:1.3), lens flare, worst quality, harsh shadows", "harsh shadows"); !slices.Equal(got, []string{"text", "lens flare"}) {
		t.Errorf("a negative prompt should drop quality tags and the model's default: %q", got)
	}
}

func TestOnlyVisualAsksAreWritten(t *testing.T) {
	t.Parallel()
	for phrase, want := range map[string]bool{"varied": false, "varied looks": false, "extreme": false, "lora's": false, "tight though": false,
		"unique jewellery": true, "misty pine forest": true} {
		if got := Visual(phrase); got != want {
			t.Errorf("%q visual = %v", phrase, got)
		}
	}
}

func TestRequestsSkipNoise(t *testing.T) {
	t.Parallel()
	if avoid, want := Requested("no long shots, and give me long hair"); len(avoid) != 0 || !slices.Equal(want, []string{"long hair"}) {
		t.Errorf("noise alone should name nothing: %q %q", avoid, want)
	}
}
