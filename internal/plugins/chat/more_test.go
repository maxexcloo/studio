package chat

import (
	"strings"
	"testing"
)

func TestValidateMorePromptsEnforcesVariety(t *testing.T) {
	t.Parallel()
	source := "A red fox standing on a mossy stone bridge over a misty forest stream at golden hour, 35mm film"
	earlier := []string{
		"A red fox curled asleep beneath snowy pine roots during quiet blue-hour twilight, 35mm film",
	}

	if got := validateMorePrompts(source, earlier, []string{
		"A red fox standing on a mossy stone bridge over a misty forest stream at golden hour, 35mm film, warm glow",
	}, 2); !strings.Contains(got, "source prompt") {
		t.Fatalf("near-copy of source should be rejected, got %q", got)
	}

	if got := validateMorePrompts(source, earlier, []string{
		"A red fox curled asleep beneath snowy pine roots during quiet blue-hour twilight, 35mm film grain",
	}, 2); !strings.Contains(got, "earlier variation") {
		t.Fatalf("repeat of earlier variation should be rejected, got %q", got)
	}

	if got := validateMorePrompts(source, earlier, []string{
		"A red fox trotting across sunlit desert dunes at noon in crisp shadows, wide angle 35mm film",
		"A red fox trotting across sunlit desert dunes at noon with crisp shadows, wide shot 35mm film",
	}, 2); !strings.Contains(got, "too alike") {
		t.Fatalf("near-duplicate pair should be rejected, got %q", got)
	}

	if got := validateMorePrompts(source, earlier, []string{
		"Close-up of a red fox peeking through rain-streaked greenhouse glass under overcast daylight, 35mm film",
		"Wide low-angle view of a red fox bounding across wet harbor cobbles beneath neon night reflections, 35mm film",
	}, 2); got != "" {
		t.Fatalf("distinct variations should pass, got %q", got)
	}
}
