package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

// Automatic goes by who asked: a person's work gets both cards whatever its size, even with the
// one-card member resident, and Dream's gets one, keeping the resident member while
// its waiting images finish before the other loads. A chosen Speed or GPU Use overrides it; a video
// always gets both.
func TestGPUUsePicksAPoolsMember(t *testing.T) {
	t.Parallel()
	own := store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}
	dream := store.Job{Kind: "image", Model: "krea", Origin: "dream"}
	with := func(job store.Job, kind, speed string) store.Job {
		job.Kind, job.Speed = kind, speed
		return job
	}
	for name, c := range map[string]struct {
		job      store.Job
		use      string
		resident string
		waiting  int
		want     string
	}{
		"a person's image":                         {job: own, waiting: 1, want: "krea-fast"},
		"a person's batch of 40":                   {job: own, waiting: 40, want: "krea-fast"},
		"a person's, one-card member resident":     {job: own, resident: "krea-1card", waiting: 1, want: "krea-fast"},
		"a chat's":                                 {job: store.Job{Kind: "image", Model: "krea", Origin: "chat"}, waiting: 1, want: "krea-fast"},
		"Dream's":                                  {job: dream, waiting: 1, want: "krea-1card"},
		"Dream's few, two-card member resident":    {job: dream, resident: "krea-fast", waiting: 2, want: "krea-fast"},
		"Dream's many, two-card member resident":   {job: dream, resident: "krea-fast", waiting: 40, want: "krea-1card"},
		"Dream's video, one-card member resident":  {job: with(dream, "video", ""), resident: "krea-1card", want: "krea-fast"},
		"Dream's video":                            {job: with(dream, "video", ""), waiting: 1, want: "krea-fast"},
		"a person's Side by Side":                  {job: with(own, "image", store.SpeedSide), resident: "krea-fast", waiting: 1, want: "krea-1card"},
		"Dream's Full Speed":                       {job: with(dream, "image", store.SpeedFull), resident: "krea-1card", waiting: 1, want: "krea-fast"},
		"a person's under GPU Use Side by Side":    {job: own, use: config.GPUSideBySide, waiting: 1, want: "krea-1card"},
		"a person's video under Side by Side":      {job: with(own, "video", ""), use: config.GPUSideBySide, waiting: 1, want: "krea-fast"},
		"Dream's under GPU Use Full Speed":         {job: dream, use: config.GPUFullSpeed, resident: "krea-1card", waiting: 1, want: "krea-fast"},
		"Full Speed chosen under GPU Use one card": {job: with(own, "image", store.SpeedFull), use: config.GPUSideBySide, waiting: 1, want: "krea-fast"},
	} {
		q := &Queue{view: kreaPool(c.resident, ""), gpuUse: c.use}
		member, side := q.member(c.job, c.waiting, 4)
		if member != c.want || side != (c.want == "krea-1card") {
			t.Errorf("%s runs on %q, side by side %v; want %q", name, member, side, c.want)
		}
	}
}

// While a text or speech model holds one card, a person's image runs on the other card alone, unless
// the one-card member can't make it. Dream's images, videos and a chosen Speed or GPU Use are as they
// are without one.
func TestTextHoldingACardMovesAPersonsImages(t *testing.T) {
	t.Parallel()
	own := store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}
	asks := func(s store.JobRequestSummary) store.Job {
		job := own
		job.RequestSummary = &s
		return job
	}
	with := func(kind, origin, speed string) store.Job {
		return store.Job{Kind: kind, Model: "krea", Origin: origin, Speed: speed}
	}
	small, large := "1024x1024", "2048x2048"
	writer := radiance.FleetModel{ID: "writer", TP: 1, State: "resident"}
	text := func(change func(*radiance.FleetModel)) radiance.FleetModel {
		m := writer
		change(&m)
		return m
	}
	for name, c := range map[string]struct {
		job  store.Job
		use  string
		text radiance.FleetModel
		want string
	}{
		"open and idle":              {job: own, text: writer, want: "krea-1card"},
		"answering":                  {job: own, text: text(func(m *radiance.FleetModel) { m.InFlight = 1 }), want: "krea-1card"},
		"opening":                    {job: own, text: text(func(m *radiance.FleetModel) { m.State = "loading" }), want: "krea-1card"},
		"a voice":                    {job: own, text: text(func(m *radiance.FleetModel) { m.ID = "voice" }), want: "krea-1card"},
		"a listener":                 {job: own, text: text(func(m *radiance.FleetModel) { m.ID = "listener" }), want: "krea-1card"},
		"not loaded":                 {job: own, text: text(func(m *radiance.FleetModel) { m.State = "cold" }), want: "krea-fast"},
		"parked":                     {job: own, text: text(func(m *radiance.FleetModel) { m.State = "parked" }), want: "krea-fast"},
		"across both cards":          {job: own, text: text(func(m *radiance.FleetModel) { m.TP = 2 }), want: "krea-fast"},
		"on the text server":         {job: own, text: text(func(m *radiance.FleetModel) { m.TextServer = true }), want: "krea-fast"},
		"only embeddings":            {job: own, text: text(func(m *radiance.FleetModel) { m.ID = "embedder" }), want: "krea-fast"},
		"only music":                 {job: own, text: text(func(m *radiance.FleetModel) { m.ID = "band" }), want: "krea-fast"},
		"a request one card takes":   {job: asks(store.JobRequestSummary{Size: &small, References: []int64{1, 2}}), text: writer, want: "krea-1card"},
		"too large for one card":     {job: asks(store.JobRequestSummary{Size: &large}), text: writer, want: "krea-fast"},
		"too many pictures":          {job: asks(store.JobRequestSummary{References: []int64{1, 2, 3}}), text: writer, want: "krea-fast"},
		"LoRAs one card won't apply": {job: asks(store.JobRequestSummary{Loras: []string{"grain:1"}}), text: writer, want: "krea-fast"},
		"a person's video":           {job: with("video", store.OriginComposer, ""), text: writer, want: "krea-fast"},
		"a person's Full Speed":      {job: with("image", store.OriginComposer, store.SpeedFull), text: writer, want: "krea-fast"},
		"GPU Use Full Speed":         {job: own, use: config.GPUFullSpeed, text: writer, want: "krea-fast"},
		"Dream's image":              {job: with("image", "dream", ""), text: writer, want: "krea-1card"},
		"Dream's video":              {job: with("video", "dream", ""), text: writer, want: "krea-fast"},
	} {
		view := kreaPool("", "")
		view.fleet.Models[0] = c.text
		q := &Queue{view: view, gpuUse: c.use}
		if member, side := q.member(c.job, 40, 4); member != c.want || side != (c.want == "krea-1card") {
			t.Errorf("%s: runs on %q, side by side %v; want %q", name, member, side, c.want)
		}
	}
	// Dream's few stay on the two-card member already resident, beside text or not.
	q := &Queue{view: kreaPool("krea-fast", "writer")}
	if member, _ := q.member(with("image", "dream", ""), 2, 4); member != "krea-fast" {
		t.Errorf("Dream's few run on %q beside text, want the resident krea-fast", member)
	}
}

// Beside text that holds a card, a person's image takes one card only where that spares the text: not
// where both cards' member fits beside it, nor where the one-card member would push it out anyway.
func TestTextKeepsAPersonsImagesToOneCardOnlyWhereThatSparesIt(t *testing.T) {
	t.Parallel()
	const gib = int64(1) << 30
	type rows = []radiance.FleetModel
	text := func(charge int64, card string) radiance.FleetModel {
		return radiance.FleetModel{ID: "writer", TP: 1, State: "resident", Charge: charge, VRAMByCard: map[string]int64{card: charge}}
	}
	one := func(state string, cards ...int) radiance.FleetModel {
		return radiance.FleetModel{ID: "krea-1card", TP: 1, State: state, Charge: 30 * gib, Cards: cards}
	}
	two := radiance.FleetModel{ID: "krea-fast", TP: 2, State: "cold", Charge: 16 * gib}
	unloaded := radiance.FleetModel{ID: "krea-fast", TP: 2, State: "cold"}
	opening := text(8*gib, "1")
	opening.State, opening.VRAMByCard = "loading", map[string]int64{"1": gib}
	bare := opening
	bare.VRAMByCard = nil
	unsized := bare
	unsized.Charge = 0
	other := radiance.FleetModel{ID: "band", TP: 2, State: "resident", Charge: 14 * gib, VRAMByCard: map[string]int64{"0": 14 * gib, "1": 14 * gib}}
	pinned := other
	pinned.Pinned = true
	large := text(20*gib, "1")
	for name, c := range map[string]struct {
		models rows
		free   [2]int64
		want   string
	}{
		"small text, both fit beside it":            {rows{text(8*gib, "1"), one("cold"), two}, [2]int64{32, 24}, "krea-fast"},
		"both fit once another model leaves":        {rows{text(8*gib, "1"), one("cold"), two, other}, [2]int64{18, 10}, "krea-fast"},
		"another model is pinned":                   {rows{text(8*gib, "1"), one("cold"), two, pinned}, [2]int64{18, 10}, "krea-fast"},
		"large text, a free card":                   {rows{large, one("cold"), two}, [2]int64{32, 12}, "krea-1card"},
		"large text, one card parked beside it":     {rows{large, one("parked", 0), two}, [2]int64{32, 12}, "krea-1card"},
		"large text, one card parked on its card":   {rows{large, one("parked", 1), two}, [2]int64{32, 12}, "krea-fast"},
		"never loaded, one card parked on its card": {rows{large, one("parked", 1), unloaded}, [2]int64{32, 12}, "krea-fast"},
		"never loaded, one card parked beside it":   {rows{large, one("parked", 0), unloaded}, [2]int64{32, 12}, "krea-1card"},
		"small text opening, both fit":              {rows{opening, one("cold"), two}, [2]int64{32, 31}, "krea-fast"},
		"small text opening, on no card yet":        {rows{bare, one("cold"), two}, [2]int64{32, 32}, "krea-fast"},
		"text opening, its size unknown":            {rows{unsized, one("cold"), two}, [2]int64{32, 32}, "krea-1card"},
		"room but for the headroom":                 {rows{text(16*gib, "1"), one("cold"), two}, [2]int64{32, 16}, "krea-1card"},
	} {
		view := kreaPool()
		view.fleet.Models = c.models
		view.fleet.Cards = []radiance.FleetCard{{Card: 0, FreeBytes: c.free[0] * gib}, {Card: 1, FreeBytes: c.free[1] * gib}}
		q := &Queue{view: view}
		if member, side := q.member(store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}, 40, 4); member != c.want || side != (c.want == "krea-1card") {
			t.Errorf("%s: runs on %q, side by side %v; want %q", name, member, side, c.want)
		}
	}
}

// Radiance fills in a pool's request defaults only for a request naming the pool, so a pool whose
// card states other defaults than its members is sent by its own name, however its job would be placed.
func TestAPoolWithDefaultsOfItsOwnIsNamedItself(t *testing.T) {
	t.Parallel()
	const slow = `{"num_inference_steps":35,"guidance_scale":5}`
	for name, c := range map[string]struct {
		pool, one, two string
		placed         bool
	}{
		"no defaults":               {placed: true},
		"its members' defaults":     {pool: `{"guidance_scale":5.0,"num_inference_steps":35}`, one: slow, two: slow, placed: true},
		"fewer steps":               {pool: `{"num_inference_steps":8,"guidance_scale":5}`, one: slow, two: slow},
		"other guidance":            {pool: `{"num_inference_steps":35,"guidance_scale":1}`, one: slow, two: slow},
		"a LoRA":                    {pool: `{"num_inference_steps":35,"guidance_scale":5,"loras":[{"name":"turbo","weight":1}]}`, one: slow, two: slow},
		"over members without any":  {pool: `{"num_inference_steps":8}`},
		"unlike its one-card alone": {pool: slow, one: `{"num_inference_steps":8}`, two: slow},
	} {
		view := kreaPool("krea-1card")
		for id, defaults := range map[string]string{"krea": c.pool, "krea-1card": c.one, "krea-fast": c.two} {
			card := view.cards[id]
			card.ID = id
			if defaults != "" {
				if err := json.Unmarshal([]byte(defaults), &card.RequestDefaults); err != nil {
					t.Fatal(err)
				}
			}
			view.cards[id] = card
		}
		q := &Queue{ctx: t.Context(), view: view}
		if got := q.TwoWays("krea"); got != c.placed {
			t.Errorf("%s: offers a Speed %v, want %v", name, got, c.placed)
		}
		for speed, member := range map[string]string{store.SpeedFull: "krea-fast", store.SpeedSide: "krea-1card"} {
			if !c.placed {
				member = ""
			}
			job, _ := q.place(store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer, Speed: speed, Request: []byte(`{"prompt":"gum"}`)})
			if job.Member != member || job.SideBySide != (member == "krea-1card") {
				t.Errorf("%s, %s: runs on %q, side by side %v; want %q", name, speed, job.Member, job.SideBySide, member)
			}
			request, err := parameters(job)
			want := map[bool]string{true: `"` + member + `"`, false: `"krea"`}[c.placed]
			if err != nil || string(request["model"]) != want {
				t.Errorf("%s, %s: asks Radiance for %s, want %s: %v", name, speed, request["model"], want, err)
			}
		}
	}
}

// kreaHeld is a held provider over kreaPool, whose text model text says is loaded or not.
type kreaHeld struct {
	residentHeld
	text *atomic.Bool
}

func (h kreaHeld) fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	view := kreaPool("", map[bool]string{true: "writer"}[h.text.Load()])
	return view.fleet, view.cards, nil
}

// Each image of a person's batch goes by whether text holds a card as it starts: the first after the
// card frees up gets both again, and Activity says the same of those waiting.
func TestABatchTakesBothCardsOnceTextLeaves(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	held := kreaHeld{f.provider, &atomic.Bool{}}
	f.q.providers["image"], f.q.providers["video"] = held, held
	held.text.Store(true)
	f.q.readFleet(t.Context())
	batch := make([]store.Job, 4)
	for i := range batch {
		batch[i] = store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer, Request: []byte(`{"prompt":"a gum tree"}`)}
	}
	if err := f.q.AdmitBatch(t.Context(), f.account, batch, nil); err != nil {
		t.Fatal(err)
	}
	for i, text := range []bool{true, false, false, true} {
		select {
		case job := <-f.provider.started:
			if want := map[bool]string{true: "krea-1card", false: "krea-fast"}[text]; job.Member != want || job.SideBySide != text {
				t.Fatalf("image %d, text loaded %v, runs on %q, side by side %v; want %q", i+1, text, job.Member, job.SideBySide, want)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("image %d didn't start", i+1)
		}
		if i == len(batch)-1 {
			break
		}
		next := []bool{false, false, true}[i]
		held.text.Store(next)
		f.q.readFleet(t.Context())
		waiting, err := f.q.db.Waiting(t.Context(), f.account.ID)
		if err != nil || len(waiting) != len(batch)-1-i {
			t.Fatalf("%d images wait after image %d started: %v", len(waiting), i+1, err)
		}
		f.q.Annotate(t.Context(), waiting)
		if waiting[0].SideBySide != next {
			t.Errorf("with text loaded %v, the next image shows side by side %v", next, waiting[0].SideBySide)
		}
		f.provider.finish <- struct{}{}
	}
}

// kreaPool is a fleet with a text model and a pool of a one-card and a two-card member, open naming
// those loaded.
func kreaPool(open ...string) *fleetView {
	view := &fleetView{
		fleet: radiance.Fleet{Models: []radiance.FleetModel{
			{ID: "writer", TP: 1, State: "cold"},
			{ID: "krea-1card", TP: 1, State: "cold", LoadSeconds: 15},
			{ID: "krea-fast", TP: 2, State: "cold", LoadSeconds: 15},
		}},
		cards: map[string]radiance.Model{
			"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1card", "krea-fast"}},
			"krea-1card": {ID: "krea-1card", Card: []byte(`{"capabilities":{"image_generation":true}}`),
				Capabilities: radiance.Capabilities{Image: true, ImageEdit: true, ImageMaxRefs: 2, ImageMaxPixels: 1024 * 1024, LoRAs: new(bool)}},
			"writer":   {ID: "writer", Capabilities: radiance.Capabilities{Chat: true}},
			"listener": {ID: "listener", Capabilities: radiance.Capabilities{AudioInput: true}},
			"voice":    {ID: "voice", Capabilities: radiance.Capabilities{AudioCapabilities: radiance.AudioCapabilities{Audio: true, AudioKind: "speech"}}},
			"band":     {ID: "band", Capabilities: radiance.Capabilities{AudioCapabilities: radiance.AudioCapabilities{Audio: true, AudioKind: "music"}}},
			"embedder": {ID: "embedder", Capabilities: radiance.Capabilities{Embedding: true}},
		},
		at: time.Now(),
	}
	for i, m := range view.fleet.Models {
		if slices.Contains(open, m.ID) {
			view.fleet.Models[i].State = "resident"
		}
	}
	return view
}

// What Activity says of a waiting job is where it would run. A person's batch stays on both cards to
// its last image, though the one-card member is resident.
func TestAnnotateMatchesTheMemberAJobRunsOn(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(t.TempDir(), "studio.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Account(ctx, "owner", "Owner")
	if err != nil {
		t.Fatal(err)
	}
	batch := func(origin string, n int) []store.Job {
		jobs := make([]store.Job, n)
		for i := range jobs {
			jobs[i] = store.Job{AccountID: a.ID, Kind: "image", Model: "krea", Origin: origin, Request: []byte(`{"prompt":"gum"}`)}
		}
		jobs, err := db.CreateJobBatch(ctx, jobs, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return jobs
	}
	q := &Queue{ctx: ctx, db: db, gpuUse: config.GPUAutomatic, view: kreaPool("krea-1card")}
	for origin, want := range map[string]string{store.OriginComposer: "krea-fast", "dream": "krea-1card"} {
		jobs := batch(origin, 12)
		q.Annotate(ctx, jobs)
		for i, job := range jobs {
			placed, side := q.place(job)
			if placed.Member != want || side != (want == "krea-1card") || job.SideBySide != side {
				t.Fatalf("%s image %d runs on %q, side by side %v, shown as %v; want %q", origin, i+1, placed.Member, side, job.SideBySide, want)
			}
			if err := db.Write(ctx, func(tx *sql.Tx) error {
				_, err := tx.ExecContext(ctx, "UPDATE jobs SET status='done' WHERE id=?", job.ID)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// Text keeps to one card while images run beside it, as Dream's do and a person's while text holds a
// card, and otherwise leaves the member to Radiance.
func TestTextTakesOneCardBesideImagesOnTheOther(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ origin, open, want string }{
		{store.OriginComposer, "", "krea"},
		{store.OriginComposer, "writer", "krea-1card"},
		{"dream", "", "krea-1card"},
	} {
		q := &Queue{view: kreaPool(c.open), gpuUse: config.GPUAutomatic, placed: time.Now()}
		_, q.side = q.member(store.Job{Kind: "image", Model: "krea", Origin: c.origin}, 1, typicalImage)
		if got := q.textMember(t.Context(), "krea"); got != c.want {
			t.Errorf("beside a %s image with %q open, text asks for %q, want %q", c.origin, c.open, got, c.want)
		}
	}
}

func TestWatchHoldCancelsAndWaitsBeforeMutating(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		ctx, stop := context.WithCancelCause(t.Context())
		defer stop(nil)
		r := &Reporter{
			queue: &Queue{},
			run:   &run{job: store.Job{Status: "queued"}},
		}
		inReason := make(chan struct{})
		cleanup := r.watchHold(ctx, stop, func(wctx context.Context) (string, string) {
			close(inReason)
			<-wctx.Done()
			return "Loading Model", "load failed"
		}, false)
		time.Sleep(HoldPoll)
		<-inReason
		cleanup()
		if r.run.job.Waiting != "" || r.failedLoads != 0 {
			t.Fatalf("watchHold mutated state after cleanup: waiting=%q failedLoads=%d", r.run.job.Waiting, r.failedLoads)
		}
		if ctx.Err() != nil {
			t.Fatalf("watchHold cancelled parent context on cleanup: %v", ctx.Err())
		}
	})
}

type stubPreloader struct {
	fleetVal radiance.Fleet
	cardsVal map[string]radiance.Model
	loaded   chan string
}

func (s *stubPreloader) Run(context.Context, store.Job, *Reporter) error { return nil }
func (s *stubPreloader) Cancel(context.Context, store.Job) error         { return nil }
func (s *stubPreloader) fleet(context.Context) (radiance.Fleet, map[string]radiance.Model, error) {
	return s.fleetVal, s.cardsVal, nil
}
func (s *stubPreloader) preload(_ context.Context, model string) error {
	s.loaded <- model
	return nil
}
func (s *stubPreloader) invalidateFleet() {}

func TestPreloadResolvesPoolAndSkipsBusyServer(t *testing.T) {
	t.Parallel()
	stub := &stubPreloader{
		fleetVal: radiance.Fleet{
			Models: []radiance.FleetModel{
				{ID: "krea-1", TP: 1, State: "cold", Charge: 4 << 30},
				{ID: "krea-2", TP: 2, State: "cold", Charge: 8 << 30},
				{ID: "other", TP: 1, State: "resident", InFlight: 1},
			},
			Cards: []radiance.FleetCard{{Card: 0, FreeBytes: 10 << 30}, {Card: 1, FreeBytes: 10 << 30}},
		},
		cardsVal: map[string]radiance.Model{
			"krea": {ID: "krea", Virtual: true, Pool: []string{"krea-1", "krea-2"}},
		},
		loaded: make(chan string, 4),
	}
	q := &Queue{ctx: t.Context(), providers: map[string]Provider{"image": stub}, active: map[int64]*run{}, preloaded: map[string]time.Time{}}
	// Busy server: Preload must skip.
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 0 {
		t.Fatalf("preloaded while another model was in flight: %q", <-stub.loaded)
	}
	// Idle server: Preload loads the member a person's image will name, though the one-card one fits
	// free memory, and honours cooldown.
	stub.fleetVal.Models[2].InFlight = 0
	q.fleetDirty = true
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 1 {
		t.Fatalf("expected 1 preload call, got %d", len(stub.loaded))
	}
	if got := <-stub.loaded; got != "krea-2" {
		t.Fatalf("preloaded %q for a person, want both cards' krea-2", got)
	}
	q.Preload(t.Context(), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 0 {
		t.Fatalf("expected cooldown to suppress repeat preload")
	}
	q.Preload(radiance.WithBackground(t.Context()), "krea")
	q.wg.Wait()
	if len(stub.loaded) != 1 {
		t.Fatalf("expected 1 preload call for background work, got %d", len(stub.loaded))
	}
	if got := <-stub.loaded; got != "krea-1" {
		t.Fatalf("preloaded %q for background work, want one card's krea-1", got)
	}
}

// A member that can't load gives way to a working one of its pool that can make the job, until it
// opens again or has rested.
func TestAFailedMemberGivesWayToAWorkingOne(t *testing.T) {
	t.Parallel()
	own := store.Job{Kind: "image", Model: "krea", Origin: store.OriginComposer}
	large := own
	size := "2048x2048"
	large.RequestSummary = &store.JobRequestSummary{Size: &size}
	dream, video := own, own
	dream.Origin, video.Kind = "dream", "video"
	for name, c := range map[string]struct {
		job      store.Job
		one, two string
		seen     time.Duration
		paused   string
		want     string
	}{
		"both working":                    {job: own, want: "krea-fast"},
		"two-card member failed":          {job: own, two: "failed", want: "krea-1card"},
		"too large for the working one":   {job: large, two: "failed", want: "krea-fast"},
		"a video the other can't make":    {job: video, two: "failed", want: "krea-fast"},
		"Dream's, one-card member failed": {job: dream, one: "failed", want: "krea-fast"},
		"both failed":                     {job: own, one: "failed", two: "failed", want: "krea-fast"},
		"failed long ago":                 {job: own, two: "failed", seen: 2 * memberRest, want: "krea-fast"},
		"failed lately, cold since":       {job: own, two: "cold", seen: time.Minute, want: "krea-1card"},
		"failed lately, open since":       {job: own, two: "resident", seen: time.Minute, want: "krea-fast"},
		"two-card member paused":          {job: own, paused: "krea-fast", want: "krea-1card"},
		"the working one paused, too":     {job: own, two: "failed", paused: "krea-1card", want: "krea-fast"},
	} {
		q := &Queue{view: kreaPool(), paused: map[string]time.Time{}, failedAt: map[string]time.Time{}}
		for i, state := range []string{"", c.one, c.two} {
			if state != "" {
				q.view.fleet.Models[i].State = state
			}
		}
		if c.seen > 0 {
			q.failedAt["krea-fast"] = time.Now().Add(-c.seen)
		}
		if c.paused != "" {
			q.paused[c.paused] = time.Now().Add(time.Hour)
		}
		if member, side := q.member(c.job, 40, 4); member != c.want || side != (c.want == "krea-1card") {
			t.Errorf("%s: runs on %q, side by side %v; want %q", name, member, side, c.want)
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

// A named member's failures pause it alone while another works, and the pool once none does.
func TestFailuresCountAgainstThePoolOnlyOnceNoMemberWorks(t *testing.T) {
	t.Parallel()
	f := newAffinityFixture(t)
	f.q.SetBreaker(Breaker{After: 2, For: time.Hour})
	f.q.mu.Lock()
	f.q.view = kreaPool()
	f.q.mu.Unlock()
	paused := func() (ids []string) {
		for _, p := range f.q.Paused() {
			ids = append(ids, p.Model)
		}
		return ids
	}
	crash := &radiance.HTTPError{Status: 500, Message: "engine crashed"}
	fast, single := store.Job{Kind: "image", Model: "krea", Member: "krea-fast"}, store.Job{Kind: "image", Model: "krea", Member: "krea-1card"}
	f.q.failed(fast, crash)
	if got := paused(); len(got) != 0 {
		t.Fatalf("one crash paused %v", got)
	}
	f.q.failed(fast, crash)
	if got := paused(); !slices.Equal(got, []string{"krea-fast"}) {
		t.Fatalf("a crashing member paused %v", got)
	}
	f.q.failed(single, HeldError{Why: loadFailed, Failed: true})
	if got := paused(); !slices.Contains(got, "krea") {
		t.Fatalf("with no member working, paused %v", got)
	}
}

// A pool sent by its own name preloads the member Radiance would route it to, so nothing loads while
// that one is open, and never while another job is running that would lose its cards.
func TestPreloadFollowsWhereRadianceRoutesAPool(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		state string
		busy  bool
		want  []string
	}{
		"cold":              {state: "cold", want: []string{"krea-fast"}},
		"open":              {state: "resident"},
		"cold, a job's run": {state: "cold", busy: true},
	} {
		view := kreaPool()
		view.fleet.Models[1].Charge = 4 << 30
		view.fleet.Models[2].State = c.state
		view.fleet.Cards = []radiance.FleetCard{{Card: 0, FreeBytes: 10 << 30}}
		pool := view.cards["krea"]
		pool.RoutesTo = "krea-fast"
		pool.RequestDefaults = map[string]json.RawMessage{"num_inference_steps": json.RawMessage("8")}
		view.cards["krea"] = pool
		stub := &stubPreloader{fleetVal: view.fleet, cardsVal: view.cards, loaded: make(chan string, 4)}
		q := &Queue{ctx: t.Context(), providers: map[string]Provider{"image": stub}, active: map[int64]*run{}}
		if c.busy {
			q.active[1] = &run{paced: true}
		}
		q.Preload(t.Context(), "krea")
		q.wg.Wait()
		close(stub.loaded)
		var got []string
		for id := range stub.loaded {
			got = append(got, id)
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: preloaded %q, want %q", name, got, c.want)
		}
	}
}
