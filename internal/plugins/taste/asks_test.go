package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

var newTasteStore = testsqlite.Template(func(ctx context.Context, db *store.Store) error {
	if err := library.Migrate(ctx, db); err != nil {
		return err
	}
	sub, _ := fs.Sub(schema, "migrations")
	return db.MigratePlugin(ctx, "taste", sub)
})

func tasteStore(t testing.TB) (*service, store.Account) {
	t.Helper()
	db := newTasteStore(t)
	a, err := db.Account(t.Context(), "person", "Person")
	if err != nil {
		t.Fatal(err)
	}
	return &service{Services: plugin.Services{Store: db, Publish: func(int64, string, any) error { return nil }}, learnt: map[int64]learnt{}}, a
}

func write(t *testing.T, s *service, do func(*sql.Tx) error) {
	t.Helper()
	if err := s.Store.Write(t.Context(), do); err != nil {
		t.Fatal(err)
	}
}

func hear(t *testing.T, s *service, account int64, source, text string) {
	t.Helper()
	if _, err := Heard(t.Context(), s.Store, account, source, text); err != nil {
		t.Fatal(err)
	}
}

// learntAsks are what the account keeps asking for, as kind:phrase.
func learntAsks(t *testing.T, s *service, account int64) []string {
	t.Helper()
	p, err := s.profile(t.Context(), account)
	if err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, a := range p.Asks {
		out = append(out, a.Kind+":"+a.Phrase)
	}
	return out
}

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
		avoid, want := requested(c.text)
		if !slices.Equal(avoid, c.avoid) || !slices.Equal(want, c.want) {
			t.Errorf("%q: avoid %q want %q, expected %q and %q", c.text, avoid, want, c.avoid, c.want)
		}
	}
	avoid, want := described("A fox sitting on a wall with no people, soft window light, film grain, best quality")
	if !slices.Equal(avoid, []string{"people"}) || !slices.Equal(want, []string{"soft window light", "film grain"}) {
		t.Errorf("a prompt's own descriptions: avoid %q want %q", avoid, want)
	}
	if got := unwanted("(text:1.3), lens flare, worst quality, harsh shadows", "harsh shadows"); !slices.Equal(got, []string{"text", "lens flare"}) {
		t.Errorf("a negative prompt should drop quality tags and the model's default: %q", got)
	}
}

func TestRepeatedAvoidanceIsLearntUntilRemoved(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	hear(t, s, a.ID, "chat:c:1", "don't add hats")
	hear(t, s, a.ID, "chat:c:1", "don't add hats")
	hear(t, s, a.ID, "chat:c:3", "no hat please")
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Fatalf("two requests, one read twice, were learnt: %q", got)
	}
	changed, err := Heard(ctx, s.Store, a.ID, "chat:d:1", "remove the hat")
	if err != nil || !changed {
		t.Fatalf("the third request should be reported as learnt: %v %v", changed, err)
	}
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"avoid:hat"}) {
		t.Fatalf("three requests were not learnt as one avoidance: %q", got)
	}
	// It is a rule in every area, even one whose taste is off.
	for _, area := range []string{"chats", "dream", "writing"} {
		steering, err := SteeringFor(ctx, s.Store, a.ID, area)
		if err != nil || !slices.Equal(steering.Phrases(), []string{"hat"}) || !strings.Contains(strings.Join(steering.Lines(), "\n"), "Never include these or anything equivalent, not even negated: hat") {
			t.Fatalf("%s was not told of the avoidance: %+v %v", area, steering, err)
		}
	}
	// The person's own preferences stay theirs.
	if p, err := s.profile(ctx, a.ID); err != nil || len(p.Preferences.Dislikes.Refs) != 0 {
		t.Fatalf("a learnt avoidance was written into their dislikes: %+v %v", p, err)
	}

	p, _ := s.profile(ctx, a.ID)
	dismiss := func(account int64, id int64) int {
		r := httptest.NewRequest(http.MethodDelete, "/", nil)
		r.SetPathValue("id", fmt.Sprint(id))
		w := httptest.NewRecorder()
		plugin.Handle(s.dismissAsk).Serve(w, r, store.Account{ID: account})
		return w.Code
	}
	if code := dismiss(a.ID+1, p.Asks[0].ID); code != 404 {
		t.Fatalf("another account removed it: %d", code)
	}
	if code := dismiss(a.ID, p.Asks[0].ID); code != 204 {
		t.Fatalf("remove failed: %d", code)
	}
	again := func() {
		t.Helper()
		for i := range 5 {
			hear(t, s, a.ID, fmt.Sprintf("chat:e:%d:%d", i, time.Now().UnixNano()), "never add hats")
		}
		if got := learntAsks(t, s, a.ID); len(got) != 0 {
			t.Fatalf("a removed avoidance was learnt again: %q", got)
		}
	}
	again()
	// Nor does a reset bring it back.
	if err := s.forget(ctx, a.ID, true); err != nil {
		t.Fatal(err)
	}
	again()
}

func TestAskingForSomethingEndsItsAvoidance(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	for i := range 3 {
		hear(t, s, a.ID, fmt.Sprintf("chat:c:%d", i), "no lanterns")
	}
	hear(t, s, a.ID, "chat:c:9", "add a lantern")
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Fatalf("still avoiding what they asked for: %q", got)
	}
	// What they ask for often enough is learnt too, where the area's taste is on.
	hear(t, s, a.ID, "chat:d:1", "I love lanterns")
	hear(t, s, a.ID, "chat:d:2", "more lanterns")
	for area, on := range map[string]bool{"dream": true, "chats": false} {
		steering, err := SteeringFor(t.Context(), s.Store, a.ID, area)
		if err != nil || strings.Contains(steering.Learnt, "Often asks for lanterns") != on {
			t.Errorf("%s: %q %v", area, steering.Learnt, err)
		}
	}
	// Their own dislike of it decides, marked never or not.
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO taste_profiles VALUES (?,'{"dislikes":{"text":"","refs":[{"kind":"words","id":"lantern"}]},"areas":["dream"]}')`, a.ID)
		return err
	})
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Errorf("a pattern overrode the person's own preference: %q", got)
	}
}

func TestAskingForVarietyExplores(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	for i := range 3 {
		hear(t, s, a.ID, fmt.Sprintf("chat:c:%d", i), "give me varied looks")
	}
	if steering, err := SteeringFor(t.Context(), s.Store, a.ID, "dream"); err != nil || !steering.Explore {
		t.Errorf("asking for varied looks should explore: %+v %v", steering, err)
	}
}

func TestJobsTeachAcrossDaysAndOnlyThePersonsWords(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	job := func(origin, prompt, negative string, daysAgo int) {
		t.Helper()
		request, _ := json.Marshal(map[string]string{"prompt": prompt, "negative_prompt": negative})
		write(t, s, func(tx *sql.Tx) error {
			_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,origin,prompt,negative_prompt)
				VALUES (?,'image','m',?,'done',?,0,?,?,?)`, a.ID, string(request), time.Now().AddDate(0, 0, -daysAgo).UnixMilli(), origin, prompt, negative)
			return err
		})
	}
	read := func() {
		t.Helper()
		if _, err := s.hear(ctx); err != nil {
			t.Fatal(err)
		}
	}
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version)
			VALUES (0,'models','m','M','','{"kind":"image","defaults":{"negative_prompt":"harsh shadows"}}',0,1)`)
		return err
	})
	for range 5 {
		job("composer", "a harbour, soft window light", "lens flare, harsh shadows", 0)
	}
	read()
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Fatalf("one day's tries were learnt as a pattern: %q", got)
	}
	for day := 1; day < 3; day++ {
		job("composer", "a forest, soft window light", "lens flare, harsh shadows", day)
		job("chat", "a castle, deep blue fog", "signs", day)
		job("dream", "a tower, pale gold haze", "birds", day)
	}
	read()
	got := learntAsks(t, s, a.ID)
	slices.Sort(got)
	if !slices.Equal(got, []string{"avoid:lens flare", "want:soft window light"}) {
		t.Fatalf("three days of Composer prompts: %q", got)
	}
	// Chat's own negative prompts count for half.
	for day := 3; day < 7; day++ {
		job("chat", "a castle", "signs", day)
	}
	read()
	if got := learntAsks(t, s, a.ID); !slices.Contains(got, "avoid:signs") {
		t.Errorf("six days of Chat's negative prompts: %q", got)
	}
	// Iterate's steps Chat wrote are its words too, while one the person sent as typed is theirs.
	for day := 7; day < 10; day++ {
		write(t, s, func(tx *sql.Tx) error {
			var set int64
			if err := tx.QueryRow(`INSERT INTO sets(account_id,origin,origin_ref,created_at) VALUES (?,'composer',?,0) RETURNING id`,
				a.ID, fmt.Sprintf("step:%d", day)).Scan(&set); err != nil {
				return err
			}
			for _, step := range []struct {
				prompt string
				set    *int64
			}{{"a lighthouse, copper glow", &set}, {"a lighthouse, sea spray", nil}} {
				if _, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,origin,origin_ref,set_id,prompt)
					VALUES (?,'image','m','{}','done',?,0,'composer','trail:t',?,?)`, a.ID, time.Now().AddDate(0, 0, -day).UnixMilli(), step.set, step.prompt); err != nil {
					return err
				}
			}
			return nil
		})
	}
	read()
	if got := learntAsks(t, s, a.ID); slices.Contains(got, "want:copper glow") || !slices.Contains(got, "want:sea spray") {
		t.Errorf("Iterate steps Chat wrote and one sent as typed: %q", got)
	}
}

func TestDreamPassesTeachOnlyWhatNothingKeptShows(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	var media int64
	add := func(tx *sql.Tx, tags, verdict string) (id int64, err error) {
		return id, tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,tags,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','p','m',0,'dream',?,?) RETURNING id`, a.ID, tags, verdict).Scan(&id)
	}
	write(t, s, func(tx *sql.Tx) (err error) {
		if media, err = add(tx, `["clown","street"]`, "hide"); err != nil {
			return err
		}
		if _, err = add(tx, `["street"]`, "star"); err != nil {
			return err
		}
		for card := range int64(6) {
			if err := RecordPass(ctx, tx, a.ID, card, []int64{media}); err != nil {
				return err
			}
		}
		return nil
	})
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"avoid:clown"}) {
		t.Fatalf("six passes should suggest the tag nothing they kept has: %q", got)
	}
	if steering, err := s.steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 0 {
		t.Fatalf("a suggested avoidance became a rule before it was confirmed: %v %v", steering.Phrases(), err)
	}
	write(t, s, func(tx *sql.Tx) error { return ForgetPass(ctx, tx, a.ID, 5) })
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Errorf("Undo kept what the pass taught: %q", got)
	}
}

func TestBrowsedItemsTeachWantsAndOnlySuggestAvoiding(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	write(t, s, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:%d", i), "a misty pine forest", true); err != nil {
				return err
			}
			if err := RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:reddit:post:%d", i), "a grey parking garage", false); err != nil {
				return err
			}
		}
		return nil
	})
	if got := learntAsks(t, s, a.ID); !slices.Contains(got, "want:misty pine forest") || !slices.Contains(got, "avoid:grey parking garage") {
		t.Fatalf("six saved and six hidden items should teach both: %q", got)
	}
	write(t, s, func(tx *sql.Tx) error {
		for site, want := range map[string]int{"civitai": 6, "reddit": 0} {
			if got, err := Browsed(ctx, tx, a.ID, []string{site}, 40); err != nil || len(got) != want {
				t.Errorf("%s taught %d wants, %v; want %d", site, len(got), err, want)
			}
		}
		return nil
	})
	if steering, err := s.steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 0 {
		t.Fatalf("hidden items made a rule before it was confirmed: %v %v", steering.Phrases(), err)
	}
	write(t, s, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := ForgetJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:%d", i)); err != nil {
				return err
			}
		}
		return nil
	})
	if got := learntAsks(t, s, a.ID); slices.Contains(got, "want:misty pine forest") {
		t.Errorf("unsaving kept what saving taught: %q", got)
	}
	// Single-word tags and titles teach Taste too, and flipping a verdict replaces the old one cleanly.
	write(t, s, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:tag-%d", i), "cyberpunk, watercolor, best quality", true); err != nil {
				return err
			}
		}
		return nil
	})
	got := learntAsks(t, s, a.ID)
	if !slices.Contains(got, "want:cyberpunk") || !slices.Contains(got, "want:watercolor") || slices.Contains(got, "want:best quality") {
		t.Fatalf("browsed single-word tags were not learnt cleanly: %q", got)
	}
	write(t, s, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:tag-%d", i), "cyberpunk, watercolor", false); err != nil {
				return err
			}
		}
		return nil
	})
	got = learntAsks(t, s, a.ID)
	if slices.Contains(got, "want:cyberpunk") || !slices.Contains(got, "avoid:cyberpunk") {
		t.Fatalf("flipping browsed items to hidden did not replace want with avoid: %q", got)
	}
}

func TestCreationsTeachWithoutOutweighingRatings(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	day := 24 * time.Hour.Milliseconds()
	now := time.Now().UnixMilli()
	add := func(prompt, model, origin, verdict string, at int64, parent *int64) (id int64) {
		t.Helper()
		write(t, s, func(tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict,parent_id)
				VALUES (?,'image','x',2,3,0,'image/png',?,?,?,?,?,?) RETURNING id`, a.ID, prompt, model, at, origin, verdict, parent).Scan(&id)
		})
		return id
	}
	weights := func() map[string]float64 {
		t.Helper()
		samples, _, err := s.samples(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]float64{}
		for _, item := range samples {
			out[item.prompt] += item.weight
		}
		return out
	}
	reused := add("reused lagoon", "made", "composer", "neutral", now, nil)
	add("lagoon edit", "made", "composer", "neutral", now, &reused)
	add("kept meadow", "made", "chat", "neutral", now-2*day, nil)
	add("kept meadow", "made", "chat", "neutral", now-3*day, nil)
	add("uploaded glade", "made", "upload", "neutral", now-2*day, nil)
	add("dreamt glade", "made", "dream", "neutral", now-2*day, nil)
	quick := add("deleted swamp", "made", "composer", "neutral", now, nil)
	old := add("old swamp", "made", "composer", "neutral", now-2*day, nil)
	for _, id := range []int64{quick, old} {
		if _, err := s.Store.DeleteMedia(ctx, a.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	got := weights()
	if want := map[string]float64{"reused lagoon": reusedWeight, "kept meadow": keptWeight, "deleted swamp": discardedWeight}; fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("creations weighed %v, want %v", got, want)
	}

	// Any number of creations stays within half the ratings' weight.
	add("starred cliff", "rated", "composer", "star", now, nil)
	for i := range 60 {
		add(fmt.Sprintf("another meadow %d", i), "made", "composer", "neutral", now-2*day, nil)
	}
	samples, p, err := s.samples(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	liked, _ := traits(samples, p)
	score := map[string]float64{}
	for _, l := range liked {
		score[l.Name] = l.Score
	}
	if score["made"] <= 0 || score["made"] > score["rated"]/2 {
		t.Errorf("creations should teach less than half of what a star does: %v", score)
	}
	learnt, err := s.explanation(ctx, a.ID)
	if err != nil || learnt.Samples != 1 || learnt.Creations < 60 {
		t.Errorf("ratings and creations should count apart: %+v %v", learnt, err)
	}
	inspired, err := Inspiration(ctx, s.Store, taste.Facts{}, a.ID, "dream")
	if err != nil || len(inspired) < 2 || inspired[0].Prompt != "starred cliff" || inspired[1].Prompt != "reused lagoon" {
		t.Errorf("Dream should build on ratings first, then creations: %+v %v", inspired[:min(2, len(inspired))], err)
	}
	// What Dream made, however many liked results share its prompt, comes after what they made.
	add("dreamt ridge", "rated", "dream", "star", now, nil)
	add("dreamt ridge", "rated", "dream", "star", now, nil)
	inspired, err = Inspiration(ctx, s.Store, taste.Facts{}, a.ID, "dream")
	if err != nil || inspired[0].Prompt != "starred cliff" || inspired[len(inspired)-1].Prompt != "dreamt ridge" {
		t.Errorf("Dream should build on their own work before its own: %+v %v", inspired, err)
	}

	// A busy day of new ratings keeps older likes beside them, dealt in among the new.
	add("starred harbour", "rated", "composer", "star", now-60*day, nil)
	for i := range profileReading.recent + 40 {
		add(fmt.Sprintf("starred reef %d", i), "rated", "composer", "star", now+1, nil)
	}
	samples, _, err = s.samples(ctx, a.ID)
	if err != nil || len(samples) < profileReading.recent+1 || !slices.ContainsFunc(samples, func(item sample) bool { return item.prompt == "starred harbour" }) {
		t.Errorf("the profile should read an older like beside a busy day's ratings: %d %v", len(samples), err)
	}
	inspired, err = Inspiration(ctx, s.Store, taste.Facts{}, a.ID, "dream")
	if at := slices.IndexFunc(inspired, func(l taste.Liked) bool { return l.Prompt == "starred harbour" }); err != nil || at < 0 || at > olderAfter {
		t.Errorf("Dream should deal an older like in among the new, not after them: %d %v", at, err)
	}

	if err := s.forget(ctx, a.ID, false); err != nil {
		t.Fatal(err)
	}
	if got := weights(); len(got) != 0 {
		t.Errorf("a reset kept learning: %v", got)
	}
	// Deleting the account deletes its fresh results without recording them.
	add("last one", "made", "composer", "neutral", time.Now().UnixMilli(), nil)
	write(t, s, func(tx *sql.Tx) error { return deleteAccount(ctx, tx, a.ID) })
}

func deleteAccount(ctx context.Context, tx *sql.Tx, account int64) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM accounts WHERE id=?", account)
	return err
}

func TestDeletedDreamDiscardsStillTeach(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	var id int64
	write(t, s, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict,hidden)
			VALUES (?,'image','x',1,1,0,'image/png','passed swamp','m',?,'dream','hide',1) RETURNING id`, a.ID, time.Now().UnixMilli()).Scan(&id)
	})
	if _, err := s.Store.RetireMedia(ctx, a.ID, id); err != nil {
		t.Fatal(err)
	}
	samples, _, err := s.samples(ctx, a.ID)
	if err != nil || len(samples) != 1 || samples[0].prompt != "passed swamp" || samples[0].weight != -1 {
		t.Errorf("a deleted discard should still count against its traits: %+v %v", samples, err)
	}
}

func TestNonTeachingVerdictExcludedFromSamplesAndJudged(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	now := time.Now().UnixMilli()
	var id int64
	write(t, s, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,origin,verdict)
			VALUES (?,'image','x',1,1,0,'image/png','local star','m',?,'dream','star') RETURNING id`, a.ID, now).Scan(&id); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,'neutral',?,0)`, id, now)
		return err
	})
	samples, _, err := s.samples(ctx, a.ID)
	if err != nil || len(samples) != 0 {
		t.Fatalf("a non-teaching star should stay out of samples: %+v %v", samples, err)
	}
	var judged []result
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		judged, err = readResults(ctx, tx, a.ID, "m.verdict IN ('star','hide') AND "+verdictTeaches, judgedRead)
		return err
	}); err != nil || len(judged) != 0 {
		t.Fatalf("a non-teaching star should stay out of judged results: %+v %v", judged, err)
	}
	// A later gallery star (teaches=1) counts again.
	write(t, s, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,'neutral',?,1)`, id, now+1)
		return err
	})
	samples, _, err = s.samples(ctx, a.ID)
	if err != nil || len(samples) != 1 || samples[0].prompt != "local star" {
		t.Fatalf("a later teaching star should enter samples: %+v %v", samples, err)
	}
}

// Dream saves the people it casts as characters, only to taste.CastSize and without repeating anyone.
func TestDreamsCharactersStopGrowingOnceFull(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	if _, err := s.Store.SaveCharacter(ctx, a.ID, store.Character{Name: "tall man", Appearance: "someone else"}); err != nil {
		t.Fatal(err)
	}
	var people []store.Character
	read := func() {
		t.Helper()
		if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) { people, err = readCharacters(ctx, tx, a.ID); return err }); err != nil {
			t.Fatal(err)
		}
	}
	write(t, s, func(tx *sql.Tx) error {
		for _, sketch := range []string{"a tall man", "A tall man", "a girl", "an old man", "a boy", "a woman", "a baker"} {
			if _, err := addCharacter(ctx, tx, a.ID, sketch); err != nil {
				return err
			}
		}
		return nil
	})
	read()
	var got []string
	for _, c := range people {
		got = append(got, c.Name+": "+c.Appearance)
	}
	if want := []string{"Boy: a boy", "Girl: a girl", "Old man: an old man", "Tall man 2: a tall man", "Woman: a woman"}; !slices.Equal(got, want) {
		t.Fatalf("characters %q, want %q", got, want)
	}

	// Only the account's own are chosen, and one deleted since goes with the next save.
	other, err := s.Store.Account(ctx, "other", "Other")
	if err != nil {
		t.Fatal(err)
	}
	theirs, err := s.Store.SaveCharacter(ctx, other.ID, store.Character{Name: "Tom", Appearance: "a baker"})
	if err != nil {
		t.Fatal(err)
	}
	ids := []int64{people[0].ID, theirs.ID}
	if _, err := s.editProfileOf(ctx, a.ID, preferenceEdit{Characters: &ids}); err == nil {
		t.Fatal("another account's character was chosen")
	}
	if err := s.Store.DeleteCharacter(ctx, a.ID, people[0].ID); err != nil {
		t.Fatal(err)
	}
	ids = []int64{people[0].ID, people[1].ID}
	if p, err := s.editProfileOf(ctx, a.ID, preferenceEdit{Characters: &ids}); err != nil || !slices.Equal(p.Preferences.Characters, []int64{people[1].ID}) {
		t.Fatalf("kept %v: %v", p.Preferences.Characters, err)
	}
}
