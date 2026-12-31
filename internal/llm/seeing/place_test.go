package seeing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// cloudLooks is a reader whose cloud model answers each look in turn from look, given its number
// from 1.
func cloudLooks(look func(ctx context.Context, n int) (string, error)) Reader {
	sighted := radiance.Model{ID: "cloud/sighted"}
	sighted.Capabilities.ImageInput = true
	var n atomic.Int32
	return Reader{Texts: choosing.Writers{Assistant: &choosing.Assistant{
		Model:       "cloud/sighted",
		CloudModels: func(context.Context) ([]radiance.Model, error) { return []radiance.Model{sighted}, nil },
		CloudChat: func(ctx context.Context, _ string, _ []radiance.ChatMessage) (string, error) {
			return look(ctx, int(n.Add(1)))
		},
	}}}
}

func seenAt(left, top, right, bottom int, repair string) string {
	return fmt.Sprintf(`{"box":{"left":%d,"top":%d,"right":%d,"bottom":%d},"repair":%q}`, left, top, right, bottom, repair)
}

// Three looks at once keep the answer the others agree with, with its own words.
func TestThreeLooksKeepTheAnswerTheyAgreeOn(t *testing.T) {
	t.Parallel()
	const none = `{"box":null,"repair":""}`
	near, nearer, off := seenAt(200, 300, 400, 500, "near"), seenAt(210, 310, 410, 510, "nearer"), seenAt(700, 100, 900, 300, "off")
	loose, failure := seenAt(100, 200, 700, 800, "loose"), errors.New("upstream said 400")
	for name, c := range map[string]struct {
		looks [looks]any
		// want is the words of the answer kept, "" for no place.
		want string
		err  error
	}{
		"the one between the others":    {[looks]any{near, seenAt(230, 330, 430, 530, "far"), nearer}, "nearer", nil},
		"an outlier first":              {[looks]any{off, nearer, nearer}, "nearer", nil},
		"a loose one":                   {[looks]any{loose, near, near}, "near", nil},
		"one null":                      {[looks]any{none, near, near}, "near", nil},
		"the tighter of two":            {[looks]any{seenAt(190, 290, 410, 510, "wide"), near, failure}, "near", nil},
		"two nulls":                     {[looks]any{none, near, none}, "", nil},
		"no two alike":                  {[looks]any{near, off, seenAt(0, 800, 100, 900, "low")}, "", nil},
		"two that differ and a failure": {[looks]any{near, off, failure}, "", nil},
		"a place and a null":            {[looks]any{near, none, failure}, "", nil},
		"one failure":                   {[looks]any{failure, near, near}, "near", nil},
		"one that isn't JSON":           {[looks]any{"I see a hand.", near, near}, "near", nil},
		"one refusal":                   {[looks]any{radiance.ErrRefused, near, near}, "near", nil},
		"only one came back":            {[looks]any{failure, near, radiance.ErrRefused}, "near", nil},
		"none came back":                {[looks]any{failure, failure, failure}, "", failure},
		"none but a refusal":            {[looks]any{failure, "I'm sorry, but I can't help with that.", failure}, "", radiance.ErrRefused},
	} {
		// Whichever look ends first, the answer is the same.
		for turn := range looks {
			synctest.Test(t, func(t *testing.T) {
				s := cloudLooks(func(_ context.Context, n int) (string, error) {
					time.Sleep(time.Duration((n+turn)%looks) * 100 * time.Millisecond)
					if err, ok := c.looks[n-1].(error); ok {
						return "", err
					}
					return c.looks[n-1].(string), nil
				})
				// Two nulls end it with the third still out.
				defer time.Sleep(time.Second)
				got, err := s.sight(t.Context(), "find it", "")
				if !errors.Is(err, c.err) || got.Repair != c.want || (got.Box == nil) != (c.want == "") {
					t.Errorf("%s: %+v %v", name, got, err)
				}
			})
		}
	}
}

// Two looks that agree wait only briefly for the third, then stop it; two that don't wait for it.
func TestASlowThirdLookIsLeftBehind(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		second string
		wait   time.Duration
	}{
		"agreed":  {seenAt(210, 310, 410, 510, "b"), time.Second + lateLook},
		"nothing": {seenAt(700, 100, 900, 300, "b"), 20 * time.Second},
	} {
		synctest.Test(t, func(t *testing.T) {
			var stopped atomic.Bool
			s := cloudLooks(func(ctx context.Context, n int) (string, error) {
				switch n {
				case 1:
					time.Sleep(time.Second)
					return seenAt(200, 300, 400, 500, "a"), nil
				case 2:
					time.Sleep(time.Second)
					return c.second, nil
				}
				select {
				case <-time.After(20 * time.Second):
					return seenAt(200, 300, 400, 500, "c"), nil
				case <-ctx.Done():
					stopped.Store(true)
					return "", ctx.Err()
				}
			})
			start := time.Now()
			got, err := s.sight(t.Context(), "find it", "")
			if took := time.Since(start); err != nil || got.Box == nil || took != c.wait {
				t.Errorf("%s: %+v %v after %v", name, got, err, took)
			}
			synctest.Wait()
			if stopped.Load() != (name == "agreed") {
				t.Errorf("%s: the third stopped: %v", name, stopped.Load())
			}
		})
	}
}

func TestStoppingFixThisStopsEveryLook(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		var stopped atomic.Int32
		s := cloudLooks(func(ctx context.Context, _ int) (string, error) {
			<-ctx.Done()
			stopped.Add(1)
			return "", ctx.Err()
		})
		ctx, stop := context.WithTimeout(t.Context(), time.Second)
		defer stop()
		if got, err := s.sight(ctx, "find it", ""); err == nil {
			t.Errorf("found %+v", got)
		}
		if n := stopped.Load(); n != looks {
			t.Errorf("%d looks stopped", n)
		}
	})
}

// Each look is recorded as a call of its own, none a retry of another, and one cut short not at all.
func TestEachLookIsRecordedAsItsOwnCall(t *testing.T) {
	t.Parallel()
	db, err := store.Open(t.Context(), t.TempDir()+"/studio.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := cloudLooks(nil)
	var n atomic.Int32
	s.Texts.Assistant.CloudChat = func(ctx context.Context, model string, _ []radiance.ChatMessage) (string, error) {
		ctx, done := asking.Asking(ctx, model)
		defer done()
		slow := n.Add(1) == 3
		if slow {
			<-ctx.Done()
		}
		asking.Record(ctx, db.Statistics, statistics.ModelSample{Model: model, Provider: provenance.ProviderCloud, Kind: asking.Job(ctx), Succeeded: !slow})
		return seenAt(200, 300, 400, 500, "a"), ctx.Err()
	}
	if got, err := s.sight(t.Context(), "find it", ""); err != nil || got.Box == nil {
		t.Fatalf("%+v %v", got, err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.Statistics.KeepSamples(ctx)
	rows, err := db.Statistics.Performance(t.Context(), 30)
	if err != nil || len(rows) != 1 || rows[0].Kind != "inspect" || rows[0].Samples != 2 || rows[0].RetryRate != 0 || rows[0].ErrorRate != 0 {
		t.Fatalf("recorded %+v: %v", rows, err)
	}
}

// A Radiance model looks once, without a cloud or while it is out, as three would queue on its card.
func TestALocalModelLooksOnce(t *testing.T) {
	t.Parallel()
	db, err := store.Open(t.Context(), t.TempDir()+"/studio.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for name, assistant := range map[string]*choosing.Assistant{
		"no cloud":  {},
		"cloud out": cloudLooks(func(context.Context, int) (string, error) { return "", &remote.Error{Status: 503} }).Texts.Assistant,
	} {
		var asked atomic.Int32
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/v1/models":
				fmt.Fprint(w, `{"data":[{"id":"vis","state":"resident","capabilities":{"chat":true,"image":true}}]}`)
			case "/v1/chat/completions":
				asked.Add(1)
				reply, _ := json.Marshal(seenAt(200, 300, 400, 500, "a"))
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", reply)
			default:
				http.NotFound(w, r)
			}
		}))
		defer upstream.Close()
		s := Reader{Texts: choosing.Writers{Assistant: assistant, Radiance: radiance.New(upstream.URL, "fixture"), Settings: db.Settings, Models: db.Models},
			Account: accounts.Account{Access: accounts.Access{AllModels: true, Features: map[string]bool{"cloudModels": true}}}}
		if got, err := s.sight(t.Context(), "find it", "data:image/jpeg;base64,AA=="); err != nil || got.Repair != "a" || asked.Load() != 1 {
			t.Errorf("%s: %+v %v after %d looks", name, got, err, asked.Load())
		}
	}
}

// A repair is the vision model's instruction and one sentence that keeps the rest, once.
func TestARepairKeepsTheRestOfItsPlace(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"Straighten the flag's pole.":             "Straighten the flag's pole. " + KeepRest,
		" Straighten the\nflag's pole ":           "Straighten the flag's pole. " + KeepRest,
		"Straighten the flag's pole. " + KeepRest: "Straighten the flag's pole. " + KeepRest,
		`Change "BRAED" to "BREAD"`:               `Change "BRAED" to "BREAD". ` + KeepRest,
		"":                                        "",
	} {
		if got := repairWords(in); got != want {
			t.Errorf("%q reads %q", in, got)
		}
	}
	if got := repairWords(strings.Repeat("a", MaxRepair)); len([]rune(got)) > MaxRepair || !strings.HasSuffix(got, KeepRest) {
		t.Errorf("%d letters", len([]rune(got)))
	}
}
