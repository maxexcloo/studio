package queue

import (
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func TestOnlyALoadStillUnderWayIsSentAgain(t *testing.T) {
	for _, c := range []struct {
		err  error
		want bool
	}{
		{&radiance.HTTPError{Status: 503}, true},
		{&radiance.HTTPError{Status: 429}, true},
		{&radiance.HTTPError{Status: 503, Code: "load_timeout"}, false},
		{&radiance.HTTPError{Status: 503, Code: "insufficient_memory"}, false},
		{&radiance.HTTPError{Status: 503, Code: "load_failed"}, false},
	} {
		if _, again := resend(c.err); again != c.want {
			t.Errorf("%v sent again %v, want %v", c.err, again, c.want)
		}
	}
}
