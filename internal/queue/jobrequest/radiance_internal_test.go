package jobrequest

import (
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

func TestDreamAsksRadianceForLowerPriority(t *testing.T) {
	t.Parallel()
	for origin, want := range map[string]string{"dream": "-1", "": ""} {
		request, err := RadianceParams(jobs.Job{Model: "m", Origin: origin, Request: []byte(`{"prompt":"x"}`)})
		if err != nil {
			t.Fatal(err)
		}
		if got := string(request["priority"]); got != want {
			t.Errorf("origin %q sent priority %q, want %q", origin, got, want)
		}
	}
}

// A clip's seed Radiance would round comes down to one it holds, the same way each time and with room
// for its parts; any other goes as it was asked for.
func TestAClipsSeedIsOneRadianceHolds(t *testing.T) {
	t.Parallel()
	const parts = `,"parts":[{"prompt":"a","seconds":1},{"prompt":"b","seconds":1},{"prompt":"c","seconds":1}]`
	for _, test := range []struct{ kind, seed, rest, want string }{
		{"video", "7", "", "7"},
		{"video", "-1", "", "-1"},
		{"video", "null", "", "null"},
		{"video", "9007199254740991", "", "9007199254740991"},
		{"video", "9007199254740992", "", "0"},
		{"video", "9007199254740988", parts, "9007199254740988"},
		{"video", "9007199254740990", parts, "4503599627370494"},
		{"video", "9223372036854775813", "", "5"},
		{"video", "9223372036854775813", parts, "5"},
		{"video", "18446744073709551615", parts, "4503599627370495"},
		{"image", "18446744073709551615", "", "18446744073709551615"},
	} {
		request, err := RadianceParams(jobs.Job{Kind: test.kind, Model: "m", Request: []byte(`{"prompt":"x","seed":` + test.seed + test.rest + `}`)})
		if err != nil {
			t.Fatal(err)
		}
		if got := string(request["seed"]); got != test.want {
			t.Errorf("%s seed %s%s was sent as %s, want %s", test.kind, test.seed, test.rest, got, test.want)
		}
	}
	if request, _ := RadianceParams(jobs.Job{Kind: "video", Model: "m", Request: []byte(`{"prompt":"x"}`)}); request["seed"] != nil {
		t.Errorf("a clip with no seed was sent %s", request["seed"])
	}
}
