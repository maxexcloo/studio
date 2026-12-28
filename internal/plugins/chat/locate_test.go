package chat

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

func TestAFaultsPlaceComesFromTheVisionModelsBox(t *testing.T) {
	t.Parallel()
	db, err := store.Open(t.Context(), t.TempDir()+"/studio.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Each call has a service and answer of its own, as two nulls end it with a look still out.
	locate := func(reply string, failure error) inspection {
		s := cloudLooks(nil)
		s.Store = db
		s.Assistant.CloudChat = func(_ context.Context, _ string, messages []radiance.ChatMessage) (string, error) {
			if !strings.Contains(messages[0].Content, `"six fingers"`) || !strings.Contains(messages[0].Content, prompts.Instruct) || len(messages[0].Images) != 1 {
				t.Errorf("asked %+v", messages)
			}
			return reply, failure
		}
		return s.locateImage(t.Context(), store.Account{}, "a portrait", "six fingers", "data:image/jpeg;base64,AA==")
	}
	for name, c := range map[string]struct {
		reply  string
		err    error
		status string
		area   *Area
	}{
		"a place gets a margin":     {`{"box":{"left":200,"top":300,"right":400,"bottom":400},"repair":"A hand."}`, nil, "found", &Area{17, 27, 43, 43}},
		"a large one gets a share":  {`{"box":{"left":200,"top":100,"right":700,"bottom":600},"repair":"A hand."}`, nil, "found", &Area{14, 4, 76, 66}},
		"a small one gets more":     {`{"box":{"left":500,"top":500,"right":510,"bottom":510},"repair":"A hand."}`, nil, "found", &Area{47, 47, 54, 54}},
		"partly off is cut":         {`{"box":{"left":-50,"top":900,"right":100,"bottom":1200},"repair":"A hand."}`, nil, "found", &Area{0, 87, 13, 100}},
		"off the picture":           {`{"box":{"left":1100,"top":100,"right":1300,"bottom":200},"repair":""}`, nil, "not-found", nil},
		"edges the wrong way round": {`{"box":{"left":400,"top":100,"right":300,"bottom":200},"repair":""}`, nil, "not-found", nil},
		"nearly all of it":          {`{"box":{"left":10,"top":10,"right":990,"bottom":990},"repair":"A hand."}`, nil, "not-found", nil},
		"no fault there":            {`{"box":null,"repair":""}`, nil, "not-found", nil},
		"an edge left out":          {`{"box":{"left":10,"top":10,"right":90},"repair":""}`, nil, "not-found", nil},
		"no answer":                 {`I see a hand.`, nil, "unavailable", nil},
		"a refusal in words":        {`I'm sorry, but I can't help with that.`, nil, "unavailable", nil},
		"a refusal":                 {"", radiance.ErrRefused, "unavailable", nil},
		"a failure":                 {"", errors.New("upstream said 400: invalid image_url"), "unavailable", nil},
	} {
		got := locate(c.reply, c.err)
		if got.Status != c.status || (got.Area == nil) != (c.area == nil) || got.Area != nil && *got.Area != *c.area || (got.Reason == "") != (c.status == "found") {
			t.Errorf("%s: %+v %+v", name, got, got.Area)
		}
	}
	sign := `{"box":{"left":200,"top":300,"right":400,"bottom":400},"repair":"Change the word \"BRAED\" to \"BREAD\", spelled B-R-E-A-D."}`
	if got := locate(sign, nil); got.Repair != `Change the word "BRAED" to "BREAD", spelled B-R-E-A-D. `+keepRest {
		t.Errorf("a misspelt sign is repaired by %q", got.Repair)
	}
	if got := locate("", radiance.ErrRefused); !strings.Contains(got.Reason, "declined") {
		t.Errorf("a refusal reads %q", got.Reason)
	}
}

// cloudLooks is a service whose cloud model answers each look in turn from look, given its number
// from 1.
func cloudLooks(look func(ctx context.Context, n int) (string, error)) *service {
	sighted := radiance.Model{ID: "cloud/sighted"}
	sighted.Capabilities.ImageInput = true
	var n atomic.Int32
	return &service{Services: plugin.Services{Assistant: &radiance.Assistant{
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
				got, err := s.sight(t.Context(), store.Account{}, "find it", "")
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
			got, err := s.sight(t.Context(), store.Account{}, "find it", "")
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
		if got, err := s.sight(ctx, store.Account{}, "find it", ""); err == nil {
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
	s.Assistant.CloudChat = func(ctx context.Context, model string, _ []radiance.ChatMessage) (string, error) {
		ctx, done := radiance.Asking(ctx, model)
		defer done()
		slow := n.Add(1) == 3
		if slow {
			<-ctx.Done()
		}
		radiance.Record(ctx, db, store.ModelSample{Model: model, Provider: store.ProviderCloud, Kind: radiance.Job(ctx), Succeeded: !slow})
		return seenAt(200, 300, 400, 500, "a"), ctx.Err()
	}
	if got, err := s.sight(t.Context(), store.Account{}, "find it", ""); err != nil || got.Box == nil {
		t.Fatalf("%+v %v", got, err)
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	db.KeepSamples(ctx)
	rows, err := db.Performance(t.Context(), 30)
	if err != nil || len(rows) != 1 || rows[0].Kind != "inspect" || rows[0].Samples != 2 || rows[0].RetryRate != 0 || rows[0].ErrorRate != 0 {
		t.Fatalf("recorded %+v: %v", rows, err)
	}
}

// A Radiance model looks once, without a cloud or while it is out, as three would queue on its card.
func TestALocalModelLooksOnce(t *testing.T) {
	t.Parallel()
	for name, assistant := range map[string]*radiance.Assistant{
		"no cloud":  {},
		"cloud out": cloudLooks(func(context.Context, int) (string, error) { return "", &remote.Error{Status: 503} }).Assistant,
	} {
		s, a, _ := uncensoredChat(t, true, true, nil)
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
		s.Radiance, s.Assistant = radiance.New(upstream.URL, "fixture"), assistant
		if got, err := s.sight(t.Context(), a, "find it", "data:image/jpeg;base64,AA=="); err != nil || got.Repair != "a" || asked.Load() != 1 {
			t.Errorf("%s: %+v %v after %d looks", name, got, err, asked.Load())
		}
	}
}

// A repair is the vision model's instruction and one sentence that keeps the rest, once.
func TestARepairKeepsTheRestOfItsPlace(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"Straighten the flag's pole.":             "Straighten the flag's pole. " + keepRest,
		" Straighten the\nflag's pole ":           "Straighten the flag's pole. " + keepRest,
		"Straighten the flag's pole. " + keepRest: "Straighten the flag's pole. " + keepRest,
		`Change "BRAED" to "BREAD"`:               `Change "BRAED" to "BREAD". ` + keepRest,
		"":                                        "",
	} {
		if got := repairWords(in); got != want {
			t.Errorf("%q reads %q", in, got)
		}
	}
	if got := repairWords(strings.Repeat("a", maxRepair)); len([]rune(got)) > maxRepair || !strings.HasSuffix(got, keepRest) {
		t.Errorf("%d letters", len([]rune(got)))
	}
}

// A soft edge stays within half the least margin of the picture the run reads, and the composer's most.
func TestARepairsEdgeSuitsThePictureItReads(t *testing.T) {
	t.Parallel()
	for want, item := range map[int64]store.Media{
		1:        {Width: 64, Height: 48},
		15:       {Width: 1536, Height: 1024},
		31:       {Width: 1024, Height: 1024, UpscaleWidth: 2048, UpscaleHeight: 2048},
		mostSoft: {Width: 8000, Height: 6000},
	} {
		if got := softness(item); got != want {
			t.Errorf("%d × %d is softened by %d, want %d", item.Width, item.Height, got, want)
		}
	}
}

func TestAnAreasMaskIsWhiteThereAlone(t *testing.T) {
	t.Parallel()
	url, err := Area{25, 50, 75, 100}.mask(40, 20)
	if err != nil {
		t.Fatal(err)
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(url, "data:image/png;base64,"))
	if err != nil {
		t.Fatal(err)
	}
	mask, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if mask.Bounds().Size() != image.Pt(40, 20) {
		t.Fatalf("the mask is %v", mask.Bounds())
	}
	for at, white := range map[image.Point]bool{{10, 10}: true, {29, 19}: true, {9, 10}: false, {30, 15}: false, {20, 9}: false} {
		if y, _, _, _ := mask.At(at.X, at.Y).RGBA(); (y != 0) != white {
			t.Errorf("at %v the mask is %d", at, y)
		}
	}
}

// Chat holds an area's edit until the person has seen the place, and no other edit.
func TestChatAsksBeforeItEditsAnArea(t *testing.T) {
	t.Parallel()
	edit := (&service{}).tools()["edit"]
	if !asks(edit, `{"id":1,"change":"Redraw the hand.","area":{"left":1,"top":1,"right":9,"bottom":9}}`) || asks(edit, `{"id":1,"change":"Make it night"}`) {
		t.Fatal("only an area's edit waits for the person")
	}
	var schema struct{ Properties map[string]json.RawMessage }
	if err := json.Unmarshal(edit.InputSchema, &schema); err != nil || schema.Properties["area"] == nil {
		t.Fatalf("edit's schema: %v", err)
	}
}
