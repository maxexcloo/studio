package dream

import (
	"database/sql"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestFeedDealsComparisonsAndSetsCountedApart(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var comparison int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		comparison = comparisonCard(t, tx, a.ID, "ready", "", 0, nil)
		set := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil, nil})
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET format='set',source='series' WHERE id=?", set); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
			VALUES (?,'single','image','ready','reef','x',0,'explore')`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil)}
	read := func(handler func(*httptest.ResponseRecorder)) []string {
		w := httptest.NewRecorder()
		handler(w)
		var page cardPage
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
			t.Fatal(w.Body.String())
		}
		var out []string
		for _, c := range page.Cards {
			out = append(out, c.Source)
		}
		return out
	}
	feed := read(func(w *httptest.ResponseRecorder) {
		plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards", nil), a)
	})
	if !slices.Equal(feed, []string{"explore", "series", "comparison"}) {
		t.Fatalf("the feed should deal comparison %d and the set among the single results, newest first: %v", comparison, feed)
	}
	asked := func(query string) []string {
		return read(func(w *httptest.ResponseRecorder) {
			plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards?"+query, nil), a)
		})
	}
	if got := asked("source=likes"); !slices.Equal(got, []string{"series"}) {
		t.Fatalf("the feed narrowed to results from likes should hold only the set: %v", got)
	}
	if got := asked("sort=newest"); !slices.Equal(got, feed) {
		t.Fatalf("the feed should deal newest first when asked: %v", got)
	}
	if got := asked("sort=oldest"); !slices.Equal(got, []string{"comparison", "series", "explore"}) {
		t.Fatalf("the feed should deal oldest first when asked: %v", got)
	}
	var counts deckCounts
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { counts, err = s.deck(ctx, tx, a.ID); return }); err != nil {
		t.Fatal(err)
	}
	if counts.Image.Ready != 2 || counts.Image.Comparisons != 1 {
		t.Fatalf("only comparisons should count apart from the feed's other ready cards: %+v", counts.Image)
	}
}

func TestLovePairsDoNotCountAgainstComparisonUnseen(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for range comparisonUnseen + 5 {
			id := comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil, nil})
			if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET source='love' WHERE id=?", id); err != nil {
				return err
			}
		}
		comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil, nil})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil)}
	var counts deckCounts
	if err := db.Read(ctx, func(tx *sql.Tx) (err error) { counts, err = s.deck(ctx, tx, a.ID); return }); err != nil {
		t.Fatal(err)
	}
	if counts.Image.Comparisons != 1 || counts.Image.Ready != comparisonUnseen+5 {
		t.Fatalf("love pairs must not count against comparisonUnseen: %+v", counts.Image)
	}
}

func TestDeckDealsNewestFirstAndItsBadgeRestsWhileOff(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for _, prompt := range []string{"reef", "dunes"} {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single','image','ready',?,'x',0,'explore')`, a.ID, prompt); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil), Enabled: func(string) bool { return false }}
	w := httptest.NewRecorder()
	plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards", nil), a)
	var page cardPage
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
		t.Fatal(w.Body.String())
	}
	if len(page.Cards) != 2 || page.Cards[0].Prompt != "dunes" {
		t.Fatalf("the deck should deal its newest card first: %+v", page.Cards)
	}
	count := func() int {
		w := httptest.NewRecorder()
		plugin.Handle(s.cardCounts).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/count", nil), a)
		var counts deckCounts
		if err := json.Unmarshal(w.Body.Bytes(), &counts); err != nil {
			t.Fatal(w.Body.String())
		}
		return counts.Image.Ready
	}
	if got := count(); got != 2 {
		t.Fatalf("Dream on should count its unseen cards: %d", got)
	}
	s.Override = "off"
	if got := count(); got != 0 {
		t.Fatalf("Dream off should show no unseen cards: %d", got)
	}
}

func TestVisitsCloseTogetherAreOne(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	s := &service{Store: db, Taste: tasted(db, nil)}
	visit := func() *int64 {
		w := httptest.NewRecorder()
		plugin.Handle(s.visit).Serve(w, httptest.NewRequestWithContext(ctx, "POST", "/visit", nil), a)
		var out struct{ Since *int64 }
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(w.Body.String())
		}
		return out.Since
	}
	if first, second := visit(), visit(); first != nil || second != nil {
		t.Fatal("views within one visit should have no visit before them")
	}
	const earlier = 1000
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_visits SET visited_at=? WHERE account_id=?", earlier, a.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if since := visit(); since == nil || *since != earlier {
			t.Fatalf("a new visit should answer when the last one ended: %v", since)
		}
	}
}

func TestDeckCountsSayWhyTheNewestCardFailed(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,error)
			VALUES (?1,'single','image','failed','reef','x',0,'explore','older'),(?1,'single','image','failed','dunes','x',0,'explore','newer')`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil)}
	var counts deckCounts
	err = db.Read(ctx, func(tx *sql.Tx) error {
		counts, err = s.deck(ctx, tx, a.ID)
		return err
	})
	if err != nil || counts.Image.Failed != 2 || counts.Image.Error != "newer" || counts.Video.Error != "" {
		t.Fatalf("the counts should carry the newest failure: %+v, %v", counts, err)
	}
	s.Publish = func(int64, string, any) error { return nil }
	w := httptest.NewRecorder()
	plugin.Handle(s.withdrawFailed).Serve(w, httptest.NewRequest(http.MethodPost, "/failed/withdraw", nil), a)
	err = db.Read(ctx, func(tx *sql.Tx) error {
		counts, err = s.deck(ctx, tx, a.ID)
		return err
	})
	if w.Code != http.StatusOK || w.Body.String() != "{\"withdrawn\":2}\n" || err != nil || counts.Image.Failed != 0 {
		t.Fatalf("Withdraw Failed should take every failed card out: %d %s %+v %v", w.Code, w.Body, counts, err)
	}
}

func TestMixedDeckDealsOldAndNewNoTwoAlikeInARow(t *testing.T) {
	t.Parallel()
	var cards []card
	for i := range 100 {
		kind := "image"
		if i%4 == 0 {
			kind = "video"
		}
		cards = append(cards, card{ID: int64(100 - i), Kind: kind, Source: "explore"})
	}
	deck := pickMixed(cards, 20, func(c card) string { return c.Kind })
	if len(deck) != 20 {
		t.Fatalf("the deck should hold 20: %d", len(deck))
	}
	oldest := deck[0].ID
	for i, c := range deck {
		oldest = min(oldest, c.ID)
		if i > 0 && c.Kind == deck[i-1].Kind && c.Kind == "video" {
			t.Fatalf("two videos in a row at %d: %+v", i, deck)
		}
	}
	if oldest > 10 {
		t.Fatalf("the deck should reach back to the oldest cards: %+v", deck)
	}
}

func TestCardQueriesUseIndexesAndMixedHydratesOnlyPicked(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var projectID int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled)
			VALUES (?,'Proj','d','s','',1) RETURNING id`, a.ID).Scan(&projectID); err != nil {
			return err
		}
		for i := range 40 {
			kind := "image"
			if i%3 == 0 {
				kind = "video"
			}
			var proj any
			if i%2 == 0 {
				proj = projectID
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source,project_id)
				VALUES (?,'single',?,'ready','p','r',0,'explore',?)`, a.ID, kind, proj); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Read(ctx, func(tx *sql.Tx) error {
		explain := func(view string, f deckFilter, cursor int64) string {
			t.Helper()
			clause, args := cardsFilterSQL(a.ID, view, f, cursor)
			args = append(args, 20)
			rows, err := tx.QueryContext(ctx, "EXPLAIN QUERY PLAN SELECT c.id FROM dream_cards c "+clause+" LIMIT ?", args...)
			if err != nil {
				t.Fatal(err)
			}
			steps, err := store.Collect(rows, func(rows *sql.Rows) (string, error) {
				var id, parent, unused int
				var detail string
				return detail, rows.Scan(&id, &parent, &unused, &detail)
			})
			if err != nil {
				t.Fatal(err)
			}
			return strings.Join(steps, "; ")
		}
		for name, tc := range map[string]struct {
			view   string
			filter deckFilter
			cursor int64
			index  string
		}{
			"active newest": {view: "active", filter: deckFilter{}, cursor: 0, index: "dream_cards_feed"},
			"active oldest": {view: "active", filter: deckFilter{oldest: true}, cursor: 0, index: "dream_cards_feed"},
			"project":       {view: "project", filter: deckFilter{project: projectID}, cursor: math.MaxInt64, index: "dream_cards_project"},
		} {
			plan := explain(tc.view, tc.filter, tc.cursor)
			if !strings.Contains(plan, tc.index) || strings.Contains(plan, "TEMP B-TREE") {
				t.Errorf("%s planned %q, want %s without temp B-tree", name, plan, tc.index)
			}
		}
		mixed, err := readMixedCards(ctx, tx, a.ID, "active", deckFilter{mixed: true}, 0, 20)
		if err != nil {
			return err
		}
		if len(mixed) != 20 {
			t.Fatalf("mixed deck returned %d cards, want 20", len(mixed))
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestDeckFacetsAndFiltersCoverFormatAspectLengthAndLora(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		add := func(format, kind, prompt, model, lora string, width, height int, duration float64) error {
			var cardID, jobID, mediaID int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,?,?,'ready',?,'x',0,'explore') RETURNING id`, a.ID, format, kind, prompt).Scan(&cardID); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,prompt,request,status,created_at,updated_at)
				VALUES (?,?,'radiance',?,?,'{}','done',0,0) RETURNING id`, a.ID, kind, model, prompt).Scan(&jobID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_jobs(card_id,job_id,active) VALUES (?,?,1)`, cardID, jobID); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,job_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,?,?,'x',?,?,?,'image/png',?,?,0) RETURNING id`, a.ID, jobID, kind, width, height, duration, prompt, model).Scan(&mediaID); err != nil {
				return err
			}
			if lora != "" {
				if _, err := tx.ExecContext(ctx, `INSERT INTO media_loras(media_id,account_id,name) VALUES (?,?,?)`, mediaID, a.ID, lora); err != nil {
					return err
				}
			}
			return nil
		}
		if err := add("single", "image", "wide reef", "flux", "ink", 1344, 768, 0); err != nil {
			return err
		}
		if err := add("pair", "image", "tall dune", "flux", "", 768, 1344, 0); err != nil {
			return err
		}
		if err := add("set", "video", "long wave", "h3", "motion", 1024, 1024, 15); err != nil {
			return err
		}
		if err := add("single", "video", "medium wave", "h3", "", 1280, 720, 8.04); err != nil {
			return err
		}
		if err := add("single", "video", "extended wave", "h3", "", 1280, 720, 22); err != nil {
			return err
		}
		return add("single", "video", "short wave", "h3", "", 1280, 720, 5.04)
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil)}
	fetch := func(query string) cardPage {
		t.Helper()
		w := httptest.NewRecorder()
		plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards?"+query, nil), a)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /cards?%s: %d %s", query, w.Code, w.Body.String())
		}
		var p cardPage
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	all := fetch("")
	if all.Total != 6 || all.Facets == nil {
		t.Fatalf("total=%d facets=%+v", all.Total, all.Facets)
	}
	if !slices.Equal(all.Facets.Aspects, []string{"landscape", "portrait", "square"}) ||
		!slices.Equal(all.Facets.Formats, []string{"pair", "set", "single"}) ||
		!slices.Equal(all.Facets.LoRAs, []string{"ink", "motion"}) {
		t.Fatalf("unexpected facets: %+v", all.Facets)
	}
	if got := fetch("format=pair"); got.Total != 1 || got.Cards[0].Prompt != "tall dune" {
		t.Fatalf("format=pair: %+v", got)
	}
	if got := fetch("aspect=portrait"); got.Total != 1 || got.Cards[0].Prompt != "tall dune" {
		t.Fatalf("aspect=portrait: %+v", got)
	}
	if got := fetch("lora=ink"); got.Total != 1 || got.Cards[0].Prompt != "wide reef" {
		t.Fatalf("lora=ink: %+v", got)
	}
	if got := fetch("length=short"); got.Total != 1 || got.Cards[0].Prompt != "short wave" {
		t.Fatalf("length=short: %+v", got)
	}
	if got := fetch("length=medium"); got.Total != 1 || got.Cards[0].Prompt != "medium wave" {
		t.Fatalf("length=medium: %+v", got)
	}
	if got := fetch("length=long"); got.Total != 1 || got.Cards[0].Prompt != "long wave" {
		t.Fatalf("length=long: %+v", got)
	}
	if got := fetch("length=extended"); got.Total != 1 || got.Cards[0].Prompt != "extended wave" {
		t.Fatalf("length=extended: %+v", got)
	}
}

func TestSeededMixedDeckIsStableAndPutsUndoneCardFirst(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := dreamStore(t)
	var ids []int64
	err := db.Write(ctx, func(tx *sql.Tx) error {
		for i := range 25 {
			var id int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single','image','ready',?,'x',?,'explore') RETURNING id`, a.ID, "card", i).Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Taste: tasted(db, nil), Publish: func(int64, string, any) error { return nil }}
	fetch := func(query string) []int64 {
		t.Helper()
		w := httptest.NewRecorder()
		plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards?"+query, nil), a)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /cards?%s: %d %s", query, w.Code, w.Body.String())
		}
		var p cardPage
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		out := make([]int64, len(p.Cards))
		for i, c := range p.Cards {
			out[i] = c.ID
		}
		return out
	}
	first := fetch("sort=mixed&seed=alpha")
	again := fetch("sort=mixed&seed=alpha")
	other := fetch("sort=mixed&seed=beta")
	if !slices.Equal(first, again) {
		t.Fatalf("same seed should return the same order: %v vs %v", first, again)
	}
	if slices.Equal(first, other) {
		t.Fatalf("different seeds should vary the order: %v", first)
	}
	// Marking a card undone puts it right back on top regardless of the seeded order.
	target := first[len(first)-1]
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE dream_cards SET undone_at=1000 WHERE id=?", target)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	afterUndo := fetch("sort=mixed&seed=alpha")
	if afterUndo[0] != target {
		t.Fatalf("undone card %d should lead the deck, got %v", target, afterUndo)
	}
}

func TestDeckFiltersAndFacetsByModelFamily(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			_, _ = io.WriteString(w, `{"object":"list","data":[
				{"id":"flux-dev","state":"cold","metadata":{"brand":"Flux 2","family_name":"flux2"},"capabilities":{"image_generation":true}},
				{"id":"sdxl-a","state":"cold","metadata":{"brand":"SDXL","family_name":"sdxl"},"capabilities":{"image_generation":true}}
			]}`)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(upstream.Close)
	db, a := dreamStore(t)
	err := db.Write(ctx, func(tx *sql.Tx) error {
		add := func(prompt, model string) error {
			var cardID, jobID int64
			if err := tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,kind,status,prompt,reason,created_at,source)
				VALUES (?,'single','image','ready',?,'x',0,'explore') RETURNING id`, a.ID, prompt).Scan(&cardID); err != nil {
				return err
			}
			if err := tx.QueryRowContext(ctx, `INSERT INTO jobs(account_id,kind,provider,model,prompt,request,status,created_at,updated_at)
				VALUES (?,'image','radiance',?,?,'{}','done',0,0) RETURNING id`, a.ID, model, prompt).Scan(&jobID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_jobs(card_id,job_id,active) VALUES (?,?,1)`, cardID, jobID); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, `INSERT INTO media(account_id,job_id,kind,path,width,height,duration,mime,prompt,model,created_at)
				VALUES (?,?,'image','x',1024,1024,0,'image/png',?,?,0)`, a.ID, jobID, prompt, model)
			return err
		}
		if err := add("flux reef", "flux-dev"); err != nil {
			return err
		}
		if err := add("sdxl dune", "sdxl-a"); err != nil {
			return err
		}
		return add("cloud wave", "grok-imagine-image-2.0")
	})
	if err != nil {
		t.Fatal(err)
	}
	s := &service{Store: db, Radiance: radiance.New(upstream.URL, "fixture-key"), Taste: tasted(db, nil)}
	fetch := func(query string) cardPage {
		t.Helper()
		w := httptest.NewRecorder()
		plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards?"+query, nil), a)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /cards?%s: %d %s", query, w.Code, w.Body.String())
		}
		var p cardPage
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	all := fetch("")
	if all.Total != 3 || all.Facets == nil || !slices.Equal(all.Facets.Families, []string{"flux2", "grok-imagine", "sdxl"}) {
		t.Fatalf("unexpected families facet: total=%d facets=%+v", all.Total, all.Facets)
	}
	if got := fetch("family=flux2"); got.Total != 1 || len(got.Cards) != 1 || got.Cards[0].Prompt != "flux reef" || got.Cards[0].Jobs[0].Family != "flux2" {
		t.Fatalf("family=flux2: %+v", got)
	}
	if got := fetch("family=grok-imagine"); got.Total != 1 || len(got.Cards) != 1 || got.Cards[0].Prompt != "cloud wave" || got.Cards[0].Jobs[0].Family != "grok-imagine" {
		t.Fatalf("family=grok-imagine: %+v", got)
	}
	if got := fetch("family=flux2&model=sdxl-a"); got.Total != 0 || len(got.Cards) != 0 {
		t.Fatalf("family=flux2&model=sdxl-a: %+v", got)
	}
	if got := fetch("family=unknown"); got.Total != 0 || len(got.Cards) != 0 {
		t.Fatalf("family=unknown: %+v", got)
	}
}

func TestProjectResultsRequiresID(t *testing.T) {
	t.Parallel()
	db, a := dreamStore(t)
	s := &service{Store: db, Taste: tasted(db, nil)}
	if _, err := s.projectAction(t.Context(), a, json.RawMessage(`{"action":"results"}`), []string{"results"}); err == nil {
		t.Fatal("project results without an id succeeded")
	}
}

func TestCardsSetAsideFilterAndModelNames(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, a := screenStore(t)
	if err := db.ReplaceLibraryNames(ctx, []store.LibraryName{
		{Kind: "model", Alias: "flux-2-klein", ID: "flux-2-klein", Name: "Flux 2 Klein"},
	}); err != nil {
		t.Fatal(err)
	}
	proposals := newScheduler()
	s := &service{Store: db, Taste: tasted(db, nil), Publish: func(int64, string, any) error { return nil },
		scheduler: newScheduler(), proposals: &proposals}
	var readyID, setAsideID int64
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		readyID = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
		setAsideID = comparisonCard(t, tx, a.ID, "ready", "", 0, [][]float32{nil})
		for _, id := range []int64{readyID, setAsideID} {
			if _, err := tx.Exec("UPDATE dream_cards SET format='single',members=1,source='explore' WHERE id=?", id); err != nil {
				return err
			}
			if _, err := tx.Exec("UPDATE jobs SET model='flux-2-klein' WHERE id IN (SELECT job_id FROM dream_jobs WHERE card_id=?)", id); err != nil {
				return err
			}
			if _, err := tx.Exec("UPDATE media SET model='flux-2-klein' WHERE job_id IN (SELECT job_id FROM dream_jobs WHERE card_id=?)", id); err != nil {
				return err
			}
		}
		if _, err := s.decide(ctx, tx, a.ID, setAsideID, feedback{Action: "dislike", Reason: "glitch"}); err != nil {
			return err
		}
		_, err := tx.Exec("UPDATE dream_cards SET decided_by='dream' WHERE id=?", setAsideID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	fetch := func(query string) cardPage {
		t.Helper()
		w := httptest.NewRecorder()
		plugin.Handle(s.cards).Serve(w, httptest.NewRequestWithContext(ctx, "GET", "/cards?"+query, nil), a)
		if w.Code != http.StatusOK {
			t.Fatalf("GET /cards?%s: %d %s", query, w.Code, w.Body.String())
		}
		var p cardPage
		if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	ready := fetch("")
	if ready.Total != 1 || len(ready.Cards) != 1 || ready.Cards[0].ID != readyID {
		t.Fatalf("default deck should hold only ready cards: %+v", ready)
	}
	if ready.Facets == nil || ready.Facets.SetAside != 1 || ready.Facets.ModelNames["flux-2-klein"] != "Flux 2 Klein" {
		t.Fatalf("facets should report setAside and model display names: %+v", ready.Facets)
	}
	if ready.Cards[0].Jobs[0].ModelName != "Flux 2 Klein" {
		t.Fatalf("job modelName should resolve display name: %+v", ready.Cards[0].Jobs[0])
	}
	held := fetch("status=discarded")
	if held.Total != 1 || len(held.Cards) != 1 || held.Cards[0].ID != setAsideID {
		t.Fatalf("status=discarded should hold Dream-set-aside cards: %+v", held)
	}
	// Judging a set-aside card confirms the verdict under the user and removes it from setAside.
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := s.decide(ctx, tx, a.ID, setAsideID, feedback{Action: "keep"})
		return err
	}); err != nil {
		t.Fatalf("judging a set-aside card failed: %v", err)
	}
	if after := fetch("status=discarded"); after.Total != 0 || after.Facets.SetAside != 0 {
		t.Fatalf("judged set-aside card should leave the set-aside queue: %+v", after)
	}
}
