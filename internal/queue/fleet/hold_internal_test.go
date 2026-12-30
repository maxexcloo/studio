package fleet

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// A loading model's wait says how far Radiance has got: its phase, or the share of weights read.
func TestLoadDetailFollowsRadiance(t *testing.T) {
	for _, c := range []struct {
		progress *radiance.LoadProgress
		want     string
	}{
		{nil, ""},
		{&radiance.LoadProgress{Phase: "preparing"}, " · Preparing"},
		{&radiance.LoadProgress{Phase: "reading", ReadBytes: 2, TotalBytes: 5}, " · 40% Read"},
		{&radiance.LoadProgress{Phase: "reading"}, ""},
		{&radiance.LoadProgress{Phase: "starting", ReadBytes: 5, TotalBytes: 5}, " · Starting"},
	} {
		if got := loadDetail(c.progress); got != c.want {
			t.Errorf("loadDetail(%+v) = %q, want %q", c.progress, got, c.want)
		}
	}
}

// A held request says what Radiance's fleet does with its model, in the words of Radiance 2.14: a
// model being restored has the state loading, and one waiting for room says for which.
func TestHoldReasonFollowsRadiancesFleet(t *testing.T) {
	t.Parallel()
	db := testsqlite.OpenStore(t)
	for row, want := range map[string]string{
		`"state":"cold"`:                        "",
		`"state":"resident","doing":"yielding"`: "",
		`"state":"closing","doing":"leaving"`:   "",
		`"state":"loading","doing":"loading"`:   "Loading Krea 2",
		`"state":"loading","doing":"loading","load_seconds":12.4,"restore_seconds":2`:                                                 "Loading Krea 2 · Usually 12 s",
		`"state":"loading","doing":"loading","load_seconds":12.4,"load_progress":{"phase":"reading","read_bytes":2,"total_bytes":5}`:  "Loading Krea 2 · 40% Read",
		`"state":"loading","doing":"loading","load_seconds":12.4,"load_progress":{"phase":"starting","read_bytes":5,"total_bytes":5}`: "Loading Krea 2 · Starting",
		`"state":"loading","doing":"restoring","load_seconds":59.6}, {"id":"other","state":"resident"`:                                "Restoring Krea 2",
		`"state":"loading","doing":"restoring","load_seconds":90,"restore_seconds":0.3`:                                               "Restoring Krea 2 · Usually 1 s",
		`"state":"loading","doing":"restoring","restore_seconds":59.6`:                                                                "Restoring Krea 2 · Usually 1 min",
		`"state":"waiting","doing":"loading","waiting_for":"accelerator","load_progress":{"phase":"preparing"}`:                       WaitingForCard,
		`"state":"waiting","doing":"restoring","waiting_for":"host memory"`:                                                           WaitingForMemory,
	} {
		radianceStub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/admin/fleet" {
				fmt.Fprintf(w, `{"models":[{"id":"krea",%s}]}`, row)
				return
			}
			fmt.Fprint(w, `{"data":[{"id":"krea","metadata":{"display_name":"Krea 2"}}]}`)
		}))
		why, failure := HoldReason(radiance.New(radianceStub.URL, ""), db.Models, "krea")(t.Context())
		radianceStub.Close()
		if why != want || failure != "" {
			t.Errorf("with %s, held for %q (%q), want %q", row, why, failure, want)
		}
	}
}

// Only a load that found the cards or the machine's memory held by others waits for it; on idle ones
// it failed for a reason of its own.
func TestHoldReasonTellsABrokenLoadFromACrowdedOne(t *testing.T) {
	t.Parallel()
	const short = "Not enough memory right now"
	row := func(code string, tp int) string {
		return fmt.Sprintf(`{"id":"krea","state":"failed","error_code":%q,"tp":%d}`, code, tp)
	}
	for name, c := range map[string]struct{ models, why, failure string }{
		"alone":                       {row("insufficient_memory", 2), loadFailed, loadFailed},
		"beside a parked model":       {row("insufficient_memory", 2) + `,{"id":"o","state":"parked","vram_bytes_by_card":{"0":9}}`, loadFailed, loadFailed},
		"beside one on a card":        {row("insufficient_memory", 2) + `,{"id":"o","state":"resident","vram_bytes_by_card":{"0":9}}`, WaitingForCard, short},
		"with a card to itself":       {row("insufficient_memory", 1) + `,{"id":"o","state":"resident","vram_bytes_by_card":{"0":9}}`, loadFailed, loadFailed},
		"beside one on cards unnamed": {row("insufficient_memory", 1) + `,{"id":"o","state":"resident"}`, WaitingForCard, short},
		"refused beside a parked one": {row("unsupported", 1) + `,{"id":"o","state":"parked"}`, WaitingForMemory, radiance.LoadRefusal},
		"refused alone":               {row("unsupported", 1), "Not supported on this machine", "Not supported on this machine"},
		"files missing":               {row("weights_unavailable", 1), "Model files missing", "Model files missing"},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/admin/fleet" {
				fmt.Fprintf(w, `{"cards":[{"card":0},{"card":1}],"models":[%s]}`, c.models)
				return
			}
			fmt.Fprint(w, `{"data":[{"id":"krea"}]}`)
		}))
		why, failure := HoldReason(radiance.New(server.URL, ""), nil, "krea")(t.Context())
		server.Close()
		if why != c.why || failure != c.failure {
			t.Errorf("%s: held for %q (%q), want %q (%q)", name, why, failure, c.why, c.failure)
		}
	}
}
