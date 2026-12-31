package radiance

import (
	"context"
	"testing"
)

// A caller held up between finding what is kept out of date and asking for the next takes what another
// read has brought meanwhile, rather than asking again.
func TestACallerHeldUpTakesWhatCameMeanwhile(t *testing.T) {
	t.Parallel()
	looks := 0
	got, err := shared(t.Context(), New("http://radiance.invalid", ""), "fixture", func() (string, bool) {
		looks++
		return "kept", looks > 1
	}, func(context.Context) (string, error) {
		t.Error("it asked again")
		return "", nil
	})
	if got != "kept" || err != nil || looks != 2 {
		t.Errorf("took %q after %d looks, %v", got, looks, err)
	}
}
