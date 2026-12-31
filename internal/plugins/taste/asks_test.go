package taste

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/tastetest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// wired is Taste's parts, beside the services they are made from.
type wired struct {
	*service
	plugin.Services
}

// tasteStore is Taste over a store, made from what each of with sets up.
func tasteStore(t *testing.T, with ...func(*plugin.Services)) (wired, accounts.Account) {
	t.Helper()
	deps, a := tastetest.New(t)
	deps.Core = domains.New(domains.Offers{})
	for _, set := range with {
		set(&deps)
	}
	s := newService(deps, nil)
	deps.Core.Add(domains.Offers{Taste: offered{s}})
	return wired{s, deps}, a
}

func hear(t *testing.T, s wired, account int64, source, text string) {
	t.Helper()
	if _, err := preferences.Heard(t.Context(), s.Store, account, source, text); err != nil {
		t.Fatal(err)
	}
}

// learntAsks are what the account keeps asking for, as kind:phrase.
func learntAsks(t *testing.T, s wired, account int64) []string {
	t.Helper()
	p, err := s.profile.ReadProfile(t.Context(), accounts.Account{ID: account}, plugin.None{})
	if err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, a := range p.Asks {
		out = append(out, a.Kind+":"+a.Phrase)
	}
	return out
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
	changed, err := preferences.Heard(ctx, s.Store, a.ID, "chat:d:1", "remove the hat")
	if err != nil || !changed {
		t.Fatalf("the third request should be reported as learnt: %v %v", changed, err)
	}
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"avoid:hat"}) {
		t.Fatalf("three requests were not learnt as one avoidance: %q", got)
	}
	// It is a dislike where taste is on, never a rule, and gives way to a request that names it.
	for area, on := range map[string]bool{"chats": false, "dream": true} {
		steering, err := s.learnt.Steering(ctx, a.ID, area)
		if err != nil || len(steering.Phrases()) != 0 || slices.Contains(steering.Lines(), "Less of: hat") != on {
			t.Fatalf("%s was told of the avoidance as %q %v", area, steering.Lines(), err)
		}
		if lines := steering.Allowing("a sailor in a hat").Lines(); slices.Contains(lines, "Less of: hat") {
			t.Fatalf("%s kept off what was asked for: %q", area, lines)
		}
	}
	if never, _, err := s.learnt.Broken(ctx, a.ID, "a sailor in a hat"); err != nil || len(never) != 0 {
		t.Fatalf("a prompt was refused for what was only learnt: %q %v", never, err)
	}
	// The person's own preferences stay theirs.
	if p, err := s.profile.ReadProfile(ctx, a, plugin.None{}); err != nil || len(p.Preferences.Dislikes.Refs) != 0 {
		t.Fatalf("a learnt avoidance was written into their dislikes: %+v %v", p, err)
	}

	p, _ := s.profile.ReadProfile(ctx, a, plugin.None{})
	dismiss := func(account int64, id int64) int {
		r := httptest.NewRequest(http.MethodDelete, "/", nil)
		r.SetPathValue("id", fmt.Sprint(id))
		w := httptest.NewRecorder()
		plugin.Handle(s.preferences.DismissAsk).Serve(w, r, accounts.Account{ID: account})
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
	if _, err := s.profile.ClearProfile(ctx, a, plugin.None{}); err != nil {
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
		steering, err := s.learnt.Steering(t.Context(), a.ID, area)
		if err != nil || strings.Contains(strings.Join(steering.Lines(), "\n"), "Often asks for lanterns") != on {
			t.Errorf("%s: %q %v", area, steering.Lines(), err)
		}
	}
	// Their own dislike of it decides, marked never or not.
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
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
	if steering, err := s.learnt.Steering(t.Context(), a.ID, "dream"); err != nil || !steering.Explore {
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
		tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
			_, err := tx.Exec(`INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,origin,prompt,negative_prompt)
				VALUES (?,'image','m',?,'done',?,0,?,?,?)`, a.ID, string(request), time.Now().AddDate(0, 0, -daysAgo).UnixMilli(), origin, prompt, negative)
			return err
		})
	}
	read := func() {
		t.Helper()
		if _, err := s.preferences.Hear(ctx); err != nil {
			t.Fatal(err)
		}
	}
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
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
		tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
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
	tastetest.Write(t, s.Store, func(tx *sql.Tx) (err error) {
		if media, err = add(tx, `["clown","street"]`, "hide"); err != nil {
			return err
		}
		if _, err = add(tx, `["street"]`, "star"); err != nil {
			return err
		}
		for card := range int64(6) {
			if err := preferences.RecordPass(ctx, tx, a.ID, card, []int64{media}); err != nil {
				return err
			}
		}
		return nil
	})
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"avoid:clown"}) {
		t.Fatalf("six passes should suggest the tag nothing they kept has: %q", got)
	}
	if steering, err := s.learnt.Steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 0 {
		t.Fatalf("a suggested avoidance became a rule before it was confirmed: %v %v", steering.Phrases(), err)
	}
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error { return preferences.ForgetPass(ctx, tx, a.ID, 5) })
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Errorf("Undo kept what the pass taught: %q", got)
	}
}

func TestBrowsedItemsTeachWantsAndOnlySuggestAvoiding(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	ctx := t.Context()
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := preferences.RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:%d", i), "a misty pine forest", true); err != nil {
				return err
			}
			if err := preferences.RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:reddit:post:%d", i), "a grey parking garage", false); err != nil {
				return err
			}
		}
		return nil
	})
	if got := learntAsks(t, s, a.ID); !slices.Contains(got, "want:misty pine forest") || !slices.Contains(got, "avoid:grey parking garage") {
		t.Fatalf("six saved and six hidden items should teach both: %q", got)
	}
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		for site, want := range map[string]int{"civitai": 6, "reddit": 0} {
			if got, err := preferences.Browsed(ctx, tx, a.ID, []string{site}, 40); err != nil || len(got) != want {
				t.Errorf("%s taught %d wants, %v; want %d", site, len(got), err, want)
			}
		}
		return nil
	})
	if steering, err := s.learnt.Steering(ctx, a.ID, "dream"); err != nil || len(steering.Phrases()) != 0 {
		t.Fatalf("hidden items made a rule before it was confirmed: %v %v", steering.Phrases(), err)
	}
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := preferences.ForgetJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:%d", i)); err != nil {
				return err
			}
		}
		return nil
	})
	if got := learntAsks(t, s, a.ID); slices.Contains(got, "want:misty pine forest") {
		t.Errorf("unsaving kept what saving taught: %q", got)
	}
	// Single-word tags and titles teach Taste too, and flipping a verdict replaces the old one cleanly.
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := preferences.RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:tag-%d", i), "cyberpunk, watercolor, best quality", true); err != nil {
				return err
			}
		}
		return nil
	})
	got := learntAsks(t, s, a.ID)
	if !slices.Contains(got, "want:cyberpunk") || !slices.Contains(got, "want:watercolor") || slices.Contains(got, "want:best quality") {
		t.Fatalf("browsed single-word tags were not learnt cleanly: %q", got)
	}
	tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
		for i := range 6 {
			if err := preferences.RecordJudged(ctx, tx, a.ID, fmt.Sprintf("browse:civitai:media:tag-%d", i), "cyberpunk, watercolor", false); err != nil {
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

// What they stopped asking for is no longer what they keep asking for, either way.
func TestAnOldPatternIsForgotten(t *testing.T) {
	t.Parallel()
	s, a := tasteStore(t)
	for i := range 3 {
		hear(t, s, a.ID, fmt.Sprintf("chat:c:%d", i), "I love lanterns")
		hear(t, s, a.ID, fmt.Sprintf("chat:d:%d", i), "no hats")
	}
	age := func(days int) {
		t.Helper()
		tastetest.Write(t, s.Store, func(tx *sql.Tx) error {
			_, err := tx.Exec("UPDATE taste_asks SET created_at=?", time.Now().AddDate(0, 0, -days).UnixMilli())
			return err
		})
	}
	age(80)
	if got := learntAsks(t, s, a.ID); len(got) != 2 {
		t.Fatalf("learnt %q", got)
	}
	age(100)
	if got := learntAsks(t, s, a.ID); len(got) != 0 {
		t.Errorf("still learnt after a hundred days without a request: %q", got)
	}
	hear(t, s, a.ID, "chat:e:1", "I love lanterns")
	if got := learntAsks(t, s, a.ID); !slices.Equal(got, []string{"want:lanterns"}) {
		t.Errorf("asked for again, it is %q", got)
	}
}
