package ideas

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/ideas/ideastest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// meaning embeds a text by which of a few subjects it names, so texts of one subject are alike
// whatever their words.
func meaning(_ context.Context, texts []string) ([][]float64, error) {
	subjects := [][]string{{"harbor", "pier", "dock"}, {"forest", "woods"}, {"kitchen", "baker"}, {"desert", "dune"}}
	out := make([][]float64, len(texts))
	for i, text := range texts {
		out[i] = make([]float64, len(subjects)+1)
		out[i][len(subjects)] = 0.1
		for at, words := range subjects {
			if slices.ContainsFunc(words, func(word string) bool { return strings.Contains(text, word) }) {
				out[i][at] = 1
			}
		}
	}
	return out, nil
}

// writer answers a compiler's calls: list for ideas, prompt for an idea's prompt, and overused for the
// digest, keeping what each was sent.
type writer struct {
	mu       sync.Mutex
	list     func(try int) string
	prompt   func(idea string) string
	overused string

	named, digested int
	asked           []radiance.ChatMessage
}

func (w *writer) ask(_ context.Context, messages []radiance.ChatMessage) (string, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	system, user := messages[0].Content, messages[1].Content
	if strings.Contains(system, `{"overused": `) {
		w.digested++
		if w.overused == "" {
			return "", errors.New("out")
		}
		return w.overused, nil
	}
	if reply, ok := ideastest.Reply(system); ok {
		w.asked = messages
		w.named++
		if w.list != nil {
			reply = w.list(w.named)
		}
		return reply, nil
	}
	_, idea, _ := strings.Cut(user, "The idea: ")
	prompt := "In warm light, " + idea
	if w.prompt != nil {
		prompt = w.prompt(idea)
	}
	if prompt == "" {
		return "", errors.New("out")
	}
	return fmt.Sprintf(`{"label":"One","brief":"A brief","prompt":%q}`, prompt), nil
}

func recent(n int) (out []string) {
	for i := range n {
		out = append(out, fmt.Sprintf("a fisher%d mends nets%d on a pier%d", i, i, i))
	}
	return out
}

func TestSelectKeepsWhatIsFurthestFromRecentWorkAndTheRest(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		name       string
		brief      Brief
		candidates []string
		n          int
		words      bool
		want       []int
	}{
		{"one made lately goes", Brief{Recent: []string{"a gull on the dock"}}, []string{"boats at the harbor", "a fox in the woods"}, 1, false, []int{1}},
		{"one like another goes", Brief{}, []string{"boats at the harbor", "fog over a pier", "a fox in the woods"}, 2, false, []int{0, 2}},
		{"one like those beside it goes", Brief{Beside: []string{"deer in a forest"}}, []string{"a fox in the woods", "boats at the harbor"}, 1, false, []int{1}},
		{"taste settles a tie", Brief{Towards: []string{"a dune at noon"}}, []string{"boats at the harbor", "a camel in the desert"}, 1, false, []int{1}},
		{"likeness to a shown like earns nothing", Brief{Likes: []string{"a dune at noon"}}, []string{"boats at the harbor", "a camel in the desert"}, 1, false, []int{0}},
		{"distance outweighs taste", Brief{Towards: []string{"a dune at noon"}, Recent: []string{"tracks across a dune"}}, []string{"a camel in the desert", "boats at the harbor"}, 1, false, []int{1}},
		{"the earlier of a tie stays", Brief{}, []string{"boats at the harbor", "a fox in the woods"}, 1, false, []int{0}},
		{"all stay where no more are wanted", Brief{}, []string{"a pier", "a dock"}, 2, false, []int{0, 1}},
		{"by words, one made lately goes", Brief{Recent: []string{"rowing boats moored in fog"}}, []string{"rowing boats moored at dusk", "a fox asleep among ferns"}, 1, true, []int{1}},
		{"by words, the request tells ideas apart from one another", Brief{Request: "a cat, a dog and another cat"}, []string{"a cat", "another cat", "a dog"}, 2, true, []int{0, 2}},
	} {
		compiler := Compiler{Embed: meaning, Embedder: "embed"}
		if c.words {
			compiler = Compiler{}
		}
		got, compared, lost := compiler.Select(t.Context(), c.brief, c.candidates, c.n)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: kept %v, want %v", c.name, got, c.want)
		}
		if c.n < len(c.candidates) && (compared == "") != c.words || (lost != "") != c.words {
			t.Errorf("%s: compared by %q, lost %q", c.name, compared, lost)
		}
	}
}

// Ideas are compared by words where embeddings can't be had, and the plan says why.
func TestWordsStandInForEmbeddings(t *testing.T) {
	t.Parallel()
	asked := 0
	for name, c := range map[string]struct {
		embed func(context.Context, []string) ([][]float64, error)
		want  string
	}{
		"none is set": {nil, "No embedding model is set"},
		"it is out": {func(context.Context, []string) ([][]float64, error) {
			asked++
			return nil, errors.New("out")
		}, "The embedding model didn't answer"},
		"it answers too few": {func(context.Context, []string) ([][]float64, error) { return [][]float64{{1}}, nil }, "The embedding model didn't answer"},
		"it finds all alike": {func(_ context.Context, texts []string) ([][]float64, error) {
			return slices.Repeat([][]float64{{1, 0}}, len(texts)), nil
		}, "The embedding model couldn't tell them apart"},
	} {
		w := &writer{}
		compiler := Compiler{Ask: w.ask, Embed: c.embed, Embedder: "embed", Memory: NewMemory()}
		for range 2 {
			plan, err := compiler.Choose(t.Context(), Brief{}, 2)
			if err != nil || len(plan.Ideas) != 2 || plan.Compared != "" || !strings.Contains(plan.Detail(), c.want+", so ideas were compared by words") ||
				!strings.Contains(plan.Detail(), "Kept 2 of 6 ideas, compared by words") {
				t.Errorf("%s: %+v, %v", name, plan, err)
			}
		}
	}
	if asked != 1 {
		t.Errorf("an embedding model that is out was asked %d times in a row", asked)
	}
}

func TestEmbeddingsAreKeptBetweenCalls(t *testing.T) {
	t.Parallel()
	embedded := 0
	compiler := Compiler{Embedder: "embed", Memory: NewMemory(), Embed: func(ctx context.Context, texts []string) ([][]float64, error) {
		embedded += len(texts)
		return meaning(ctx, texts)
	}}
	b := Brief{Recent: []string{"a gull on the dock"}}
	for range 2 {
		compiler.Select(t.Context(), b, []string{"a pier", "the woods"}, 1)
	}
	if embedded != 3 {
		t.Errorf("embedded %d texts, want 3", embedded)
	}
}

func TestChooseCountsWhatTheRequestSettles(t *testing.T) {
	t.Parallel()
	never := func(text string) string {
		if strings.Contains(text, "clown") {
			return `Leave out "clown".`
		}
		return ""
	}
	for _, c := range []struct {
		name   string
		brief  Brief
		list   func(int) string
		n      int
		ideas  int
		calls  int
		detail string
	}{
		{"a request's own list is kept whole", Brief{Most: 10}, func(int) string { return `{"listed":true,"ideas":["a cat","a dog","an owl"]}` }, 1, 3, 1, "As the request listed them"},
		{"a longer list is cut and said so", Brief{Most: 2}, func(int) string { return `{"listed":true,"ideas":["a cat","a dog","an owl"]}` }, 1, 2, 1, "The first 2 of the 3 the request lists"},
		{"a whole request is never a list", Brief{Whole: true}, func(int) string { return `{"listed":true,"ideas":["a cat","a dog","an owl"]}` }, 1, 1, 1, "Kept 1 of 3 ideas"},
		{"a request's own count is met", Brief{Most: 10}, func(int) string { return `{"count":2,"ideas":["a cat","a dog","an owl"]}` }, 1, 2, 1, "Kept 2 of 3 ideas"},
		{"a second try adds to the first", Brief{}, func(try int) string { return ideastest.Ideas(fmt.Sprintf("a cat number %d", try)) }, 2, 2, 2, ""},
		{"too few are used and said so", Brief{}, func(int) string { return ideastest.Ideas("a cat", "A Cat") }, 2, 1, 2, "Only 1 of 2 ideas could be used"},
		{"what taste never includes goes", Brief{Unwanted: never}, func(int) string { return ideastest.Ideas("a clown", "a cat") }, 1, 1, 1, "No more ideas than needed could be used, so nothing was chosen"},
	} {
		w := &writer{list: c.list}
		plan, err := Compiler{Ask: w.ask}.Choose(t.Context(), c.brief, c.n)
		if err != nil || len(plan.Ideas) != c.ideas || w.named != c.calls || !strings.Contains(plan.Detail(), c.detail) || slices.Contains(plan.Ideas, "a clown") {
			t.Errorf("%s: %d calls gave %+v (%s), %v", c.name, w.named, plan, plan.Detail(), err)
		}
	}
	w := &writer{list: func(int) string { return ideastest.Ideas("a clown") }}
	if plan, err := (Compiler{Ask: w.ask}).Choose(t.Context(), Brief{Unwanted: never}, 1); err == nil {
		t.Errorf("ideas that can't be used became %+v", plan)
	}
	if _, err := (Compiler{}).Choose(t.Context(), Brief{}, 1); !errors.Is(err, choosing.ErrNoModel) {
		t.Errorf("no text model gave %v", err)
	}
}

// What recent work overuses is summed up once for a run of calls, again after enough new work, and
// a digest that fails is said.
func TestIdeasAreSteeredFromWhatRecentWorkOveruses(t *testing.T) {
	t.Parallel()
	w := &writer{overused: `{"overused":["mending nets on a pier"]}`}
	compiler := Compiler{Ask: w.ask, Memory: NewMemory()}
	choose := func(work []string) Plan {
		t.Helper()
		plan, err := compiler.Choose(t.Context(), Brief{Recent: work}, 1)
		if err != nil {
			t.Fatal(err)
		}
		return plan
	}
	if choose(recent(leastRecent - 1)); w.digested != 0 {
		t.Error("too little work was summed up")
	}
	work := recent(20)
	for _, c := range []struct{ from, digests int }{{12, 1}, {6, 1}, {0, 2}} {
		if plan := choose(work[c.from:]); w.digested != c.digests || len(plan.Overused) != 1 {
			t.Errorf("work from %d: %d digests, %+v", c.from, w.digested, plan.Overused)
		}
	}
	if !strings.Contains(w.asked[1].Content, "- mending nets on a pier") {
		t.Errorf("ideas weren't steered from it: %s", w.asked[1].Content)
	}
	out := &writer{}
	if plan, err := (Compiler{Ask: out.ask}).Choose(t.Context(), Brief{Recent: work}, 1); err != nil || !strings.Contains(plan.Detail(), "Recent work couldn't be summed up") {
		t.Errorf("a digest that failed: %+v, %v", plan, err)
	}
}

func TestCompileKeepsEachStepAndWhatWasLost(t *testing.T) {
	t.Parallel()
	guided := Brief{Guide: "GUIDE", Rules: "RULES"}
	w := &writer{}
	made, _, err := Compiler{Ask: w.ask}.Compile(t.Context(), guided, 2, "Model (version 3)")
	if err != nil || len(made) != 2 {
		t.Fatalf("%+v, %v", made, err)
	}
	for _, idea := range made {
		if len(idea.Steps) != 2 || idea.Steps[0].Step != provenance.StepIdea || idea.Steps[0].Prompt != idea.Idea || !strings.Contains(idea.Steps[0].Detail, "Kept 2 of 6 ideas") ||
			idea.Steps[1].Step != provenance.StepWritten || idea.Steps[1].Detail != "Model (version 3)" || idea.Steps[1].Prompt != idea.Prompt {
			t.Errorf("steps: %+v", idea.Steps)
		}
	}
	if strings.Contains(w.asked[0].Content, "GUIDE") {
		t.Error("ideas for a picture were asked for with its prompt's format")
	}

	for name, c := range map[string]struct {
		brief  Brief
		prompt func(string) string
		n      int
		detail string
	}{
		"one that can't be written is left out": {Brief{}, func(idea string) string {
			if strings.Contains(idea, "potter0") {
				return ""
			}
			return "In warm light, " + idea
		}, 1, "1 of 2 ideas couldn't be written"},
		"a copy is left out": {Brief{}, func(string) string { return "potter0 potter1 potter2" }, 1, "1 nearly copied another or recent work"},
		"a copy of its source is too": {Brief{Source: "a tree"}, func(idea string) string {
			return "a tree" + strings.TrimPrefix(idea, "a potter0 shapes a bowl0 in a barn0")
		}, 1, "1 nearly copied"},
		"one that would better change": {Brief{Prefer: func(string) string { return "Shorter." }}, nil, 2, ""},
	} {
		w := &writer{prompt: c.prompt, list: func(int) string {
			return ideastest.Ideas("a potter0 shapes a bowl0 in a barn0", "a potter1 shapes a bowl1 in a barn1")
		}}
		made, plan, err := Compiler{Ask: w.ask}.Compile(t.Context(), c.brief, 2, "")
		if err != nil || len(made) != c.n || !strings.Contains(plan.Detail(), c.detail) || !strings.Contains(made[0].Steps[0].Detail, c.detail) {
			t.Errorf("%s: %+v, %s, %v", name, made, plan.Detail(), err)
			continue
		}
		if used := strings.Contains(made[0].Steps[1].Detail, "Used although its check asked for another try"); used != (c.brief.Prefer != nil) {
			t.Errorf("%s: %+v", name, made[0].Steps)
		}
	}
	out := &writer{prompt: func(string) string { return "" }}
	if made, _, err := (Compiler{Ask: out.ask}).Compile(t.Context(), Brief{}, 2, ""); err == nil {
		t.Errorf("prompts that can't be written became %+v", made)
	}
}

// Of two ideas as far from recent work, the one near what the person likes is kept, and one near what
// they turn down goes.
func TestThemesPullAndPush(t *testing.T) {
	t.Parallel()
	texts := map[string][]float64{
		"boats": {1, 0, 0, .1}, "offices": {0, 1, 0, .1}, "meadows": {0, 0, 1, .1},
		"a quiet harbor": {1, 0, .1, 0}, "a cluttered desk": {0, 1, .1, 0},
	}
	c := Compiler{Embedder: "m", Embed: func(_ context.Context, in []string) (out [][]float64, _ error) {
		for _, text := range in {
			out = append(out, texts[text])
		}
		return out, nil
	}}
	candidates := []string{"offices", "meadows", "boats"}
	if got, _, lost := c.Select(t.Context(), Brief{Towards: []string{"a quiet harbor"}}, candidates, 1); lost != "" || !slices.Equal(got, []int{2}) {
		t.Errorf("a liked theme keeps %v (%s)", got, lost)
	}
	if got, _, lost := c.Select(t.Context(), Brief{Away: []string{"a cluttered desk"}}, candidates, 2); lost != "" || !slices.Equal(got, []int{1, 2}) {
		t.Errorf("a disliked theme keeps %v (%s)", got, lost)
	}
}

// Background embeddings that never got their turn hold back only other background work, so whoever waits
// on Studio next still has ideas compared by meaning, while a model that fails rests for everyone.
func TestDeferredEmbeddingsHoldBackOnlyBackgroundWork(t *testing.T) {
	t.Parallel()
	candidates := []string{"boats at the harbor", "fog over a pier", "a fox in the woods"}
	for name, c := range map[string]struct {
		err            error
		lost, compared string
		asks           int
	}{
		"waited for its turn": {fmt.Errorf("%w: %w", ErrDeferred, context.DeadlineExceeded), "The embedding model was busy with other work", "embed", 2},
		"failed":              {errors.New("out"), "The embedding model didn't answer", "", 1},
	} {
		memory, asked := NewMemory(), 0
		background := Compiler{Embedder: "embed", Memory: memory, Background: true, Embed: func(context.Context, []string) ([][]float64, error) {
			asked++
			return nil, c.err
		}}
		for range 2 {
			if _, compared, lost := background.Select(t.Context(), Brief{}, candidates, 2); compared != "" || !strings.HasPrefix(lost, c.lost) {
				t.Errorf("%s: compared by %q, lost %q", name, compared, lost)
			}
		}
		if asked != c.asks {
			t.Errorf("%s: background work asked %d times in a row", name, asked)
		}
		foreground := Compiler{Embedder: "embed", Memory: memory, Embed: meaning}
		if _, compared, lost := foreground.Select(t.Context(), Brief{}, candidates, 2); compared != c.compared {
			t.Errorf("%s: then compared by %q, lost %q", name, compared, lost)
		}
	}
}

// Background embeddings that find the fleet busy get a second look before their time runs out.
func TestBackgroundEmbeddingsOutwaitALookAtTheFleet(t *testing.T) {
	t.Parallel()
	var left time.Duration
	c := Compiler{Embedder: "embed", Memory: NewMemory(), Background: true, Embed: func(ctx context.Context, texts []string) ([][]float64, error) {
		until, _ := ctx.Deadline()
		left = time.Until(until)
		return meaning(ctx, texts)
	}}
	if _, compared, lost := c.Select(t.Context(), Brief{}, []string{"boats at the harbor", "fog over a pier", "a fox in the woods"}, 2); compared != "embed" || left <= radiance.FleetLook {
		t.Errorf("compared by %q, lost %q, with %v left", compared, lost, left)
	}
}

// After a missed turn, background embeddings only glance at the fleet, and are compared by meaning where
// room came. A glance that misses too leaves the next full wait when it was.
func TestBackgroundEmbeddingsGlanceAfterAMissedTurn(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		candidates := []string{"boats at the harbor", "fog over a pier", "a fox in the woods"}
		var room bool
		c := Compiler{Embedder: "embed", Memory: NewMemory(), Background: true, Embed: func(ctx context.Context, texts []string) ([][]float64, error) {
			if room {
				return meaning(ctx, texts)
			}
			<-ctx.Done()
			return nil, fmt.Errorf("%w: %w", ErrDeferred, ctx.Err())
		}}
		miss := func(want time.Duration) {
			t.Helper()
			start := time.Now()
			if _, compared, lost := c.Select(t.Context(), Brief{}, candidates, 2); compared != "" || !strings.HasPrefix(lost, busy) || time.Since(start) != want {
				t.Errorf("compared by %q, lost %q after %v, want %v", compared, lost, time.Since(start), want)
			}
		}
		miss(turnWait)
		time.Sleep(embedRest - glance - time.Second)
		miss(glance)
		time.Sleep(time.Second)
		miss(turnWait)
		room = true
		if _, compared, lost := c.Select(t.Context(), Brief{}, candidates, 2); compared != "embed" {
			t.Errorf("with room again compared by %q, lost %q", compared, lost)
		}
	})
}

// Where ideas start from something, they are asked of that, not of the person or what they like.
func TestIdeasStartFromWhatTheBriefOpensOn(t *testing.T) {
	t.Parallel()
	for opens, want := range map[string]string{
		"":                     "The request: (none: the ideas are yours, for this person)",
		"A keeper on the pier": "in its place and with who and what is there:\nA keeper on the pier\nThe request: (none: what happens next is yours to choose)",
	} {
		w := &writer{}
		if _, err := (Compiler{Ask: w.ask}).Choose(t.Context(), Brief{Opens: opens}, 1); err != nil {
			t.Fatal(err)
		}
		if system, user := w.asked[0].Content, w.asked[1].Content; !strings.HasSuffix(user, want) || strings.Contains(system, "this person and this request") != (opens == "") {
			t.Errorf("opening on %q asked:\n%s\n%s", opens, system, user)
		}
	}
}

// Ideas named now may be kept as JSON and chosen from later, as Choose would at once.
func TestIdeasNamedNowAreChosenLater(t *testing.T) {
	t.Parallel()
	w := &writer{list: func(int) string {
		return `{"ideas":["boats at the harbor","fog over a pier","a fox in the woods","a baker at dawn","a dune at noon","rain on the dock"]}`
	}}
	compiler := Compiler{Ask: w.ask, Embed: meaning, Embedder: "embed", Memory: NewMemory(), Background: true}
	named, err := compiler.Name(t.Context(), Brief{}, 2)
	if err != nil || len(named.Ideas) != 6 || named.Wanted != 2 || len(named.Plan.Ideas) != 0 {
		t.Fatalf("named %+v, %v", named, err)
	}
	raw, err := json.Marshal(named)
	if err != nil {
		t.Fatal(err)
	}
	var kept Candidates
	if err := json.Unmarshal(raw, &kept); err != nil {
		t.Fatal(err)
	}
	first := compiler.Keep(t.Context(), Brief{}, kept)
	if first.Compared != "embed" || len(first.Ideas) != 2 || len(first.Lost) != 0 || first.Given != 6 {
		t.Errorf("chose %+v", first)
	}
	if again := compiler.Keep(t.Context(), Brief{}, kept); !slices.Equal(again.Ideas, first.Ideas) {
		t.Errorf("chose %q, then %q", first.Ideas, again.Ideas)
	}
}

// Clips that start from a picture can differ only in what happens, so that alone is summed up for them,
// apart from the digest of an account's other work.
func TestClipsAreSteeredByWhatHappensInThem(t *testing.T) {
	t.Parallel()
	w := &writer{overused: `{"overused":["mending nets"]}`}
	var summed []string
	compiler := Compiler{Memory: NewMemory(), Ask: func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if strings.Contains(messages[0].Content, `{"overused": `) {
			summed = append(summed, messages[0].Content)
		}
		return w.ask(ctx, messages)
	}}
	for _, opens := range []string{"", "A keeper on the pier", "Another keeper", ""} {
		if _, err := compiler.Choose(t.Context(), Brief{Kind: "video", Opens: opens, Recent: recent(20)}, 1); err != nil {
			t.Fatal(err)
		}
		if happen := strings.Contains(w.asked[1].Content, "These keep happening in their recent clips"); happen != (opens != "") || !strings.Contains(w.asked[1].Content, "- mending nets") {
			t.Errorf("opening on %q was steered by: %s", opens, w.asked[1].Content)
		}
	}
	ending := strings.Repeat("she waits and waits ", 25) + "then the lamp goes out"
	var told string
	asking := Compiler{Ask: func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
		if strings.Contains(messages[0].Content, `{"overused": `) {
			told = messages[1].Content
		}
		return w.ask(ctx, messages)
	}}
	if _, err := asking.Choose(t.Context(), Brief{Kind: "video", Opens: "A keeper", Recent: append([]string{ending}, recent(10)...)}, 1); err != nil || !strings.Contains(told, "then the lamp goes out") {
		t.Errorf("the digest wasn't told how a clip ends: %q, %v", told, err)
	}
	if len(summed) != 2 || strings.Contains(summed[0], "Leave out who is there") || !strings.Contains(summed[1], "Leave out who is there, how they look and where they are") {
		t.Errorf("summed up %d times: %q", len(summed), summed)
	}
}

// Ideas that start from a picture keep apart from how a long clip ends, too.
func TestIdeasKeepApartFromHowAClipEnds(t *testing.T) {
	t.Parallel()
	recent := []string{strings.Repeat("she waits and waits ", 28) + "then walks to the harbor"}
	compiler := Compiler{Embed: meaning, Embedder: "embed", Memory: NewMemory()}
	picked, _, lost := compiler.Select(t.Context(), Brief{Kind: "video", Opens: "A keeper", Recent: recent}, []string{"she runs to the harbor", "she runs to the woods"}, 1)
	if lost != "" || !slices.Equal(picked, []int{1}) {
		t.Errorf("picked %v, %q", picked, lost)
	}
}
