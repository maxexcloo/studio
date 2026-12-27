package taste

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
)

// Taste looks for tidy-ups of its own lists at most every tidyGap per account: a like or dislike
// held firmly becomes a rule, a rule the verdicts go against stops being one, narrow entries that
// share an idea become one wider one, and entries that match nothing, repeat or contradict another
// or name a model or LoRA that has gone are removed. Learnt entries tidy more readily than the
// person's own. Nothing changes until the person accepts one.
const (
	tidyGap = 6 * time.Hour
	// tidyWaiting is how many suggestions wait at once.
	tidyWaiting = 3
	// A word or tag in judgedLeast judged results (judgedLearnt for a learnt one), ruleShare of
	// them one way, becomes a rule; a rule in as many with under looseShare its way stops being one.
	judgedLeast  = 30
	judgedLearnt = 15
	ruleShare    = .9
	looseShare   = .5
	// judgedRead is how many of the latest judged results are counted, and madeRead of those made.
	judgedRead = 1000
	madeRead   = 2000
	// A like nothing made in unmatchedFor matches (unmatchedLearnt for a learnt one), while at
	// least unmatchedLeast results were made, is too specific to keep.
	unmatchedFor    = 60 * 24 * time.Hour
	unmatchedLearnt = 30 * 24 * time.Hour
	unmatchedLeast  = 30
	// previewOf is how many of the latest results a suggestion's preview counts.
	previewOf = 100
	// sameMeaning is how alike two phrases' embeddings are when they say the same.
	sameMeaning = .9
	// generaliseLeast narrow entries make one wider one.
	generaliseLeast = 3
)

// A Suggestion is a tidy-up of Taste's lists, with why and what it would change.
type Suggestion struct {
	ID int64 `json:"id"`
	// Kind is always or never (a like or dislike becomes a rule), loosen (a rule stops being one),
	// generalise or remove.
	Kind   string `json:"kind"`
	Title  string `json:"title"`
	Why    string `json:"why"`
	Change Change `json:"change"`
	// Preview is how many of the latest 100 results it would have changed.
	Preview   int    `json:"preview"`
	Status    string `json:"status"`
	CreatedAt int64  `json:"createdAt"`
	key       string
	evidence  int
}

// A Change is what accepting a suggestion does to Likes and Dislikes and to the learnt patterns.
type Change struct {
	Likes    SideChange `json:"likes"`
	Dislikes SideChange `json:"dislikes"`
	// Forget are learnt patterns it removes.
	Forget []Pattern `json:"forget,omitempty"`
}

type SideChange struct {
	Remove []taste.Ref `json:"remove,omitempty"`
	Add    []taste.Ref `json:"add,omitempty"`
}

// A Pattern is a learnt pattern, as Asks lists it.
type Pattern struct {
	Kind   string `json:"kind"`
	Key    string `json:"key"`
	Phrase string `json:"phrase"`
}

func (c *Change) side(name string) *SideChange {
	if name == "likes" {
		return &c.Likes
	}
	return &c.Dislikes
}

// An entry is one of Taste's: one of the person's references, or a pattern it learnt.
type entry struct {
	side string
	ref  taste.Ref
	ask  *Ask
}

func (e entry) words() bool { return e.ref.Kind == "words" || e.ref.Kind == "tags" }

func (e entry) key() string {
	if e.ask != nil {
		return "ask:" + e.ask.Kind + ":" + e.ask.key
	}
	if e.words() {
		return e.side + ":words:" + taste.Key(e.ref.ID)
	}
	return e.side + ":" + e.ref.Kind + ":" + strings.ToLower(e.ref.ID)
}

// remove is the change that takes the entry out.
func (e entry) remove(c *Change) {
	if e.ask != nil {
		c.Forget = append(c.Forget, Pattern{e.ask.Kind, e.ask.key, e.ask.Phrase})
	} else {
		s := c.side(e.side)
		s.Remove = append(s.Remove, e.ref)
	}
}

func quote(phrase string) string { return "“" + phrase + "”" }

func (e entry) name() string {
	if e.ref.Kind == "models" || e.ref.Kind == "loras" {
		return quote(radiance.ModelName(e.ref.ID))
	}
	return quote(e.ref.ID)
}

// entries lists the person's references and the learnt patterns not already theirs.
func entries(p Preferences, asks []Ask) []entry {
	var out []entry
	for _, side := range []string{"likes", "dislikes"} {
		refs := p.Likes.Refs
		if side == "dislikes" {
			refs = p.Dislikes.Refs
		}
		for _, r := range refs {
			out = append(out, entry{side: side, ref: r})
		}
	}
	for i, a := range asks {
		if a.Suggested {
			continue
		}
		e := entry{side: "likes", ref: taste.Ref{Kind: "words", ID: a.Phrase}, ask: &asks[i]}
		if a.Kind == avoid {
			e.side, e.ref.Never = "dislikes", true
		}
		out = append(out, e)
	}
	return out
}

// A result is one of the account's items as tidying reads it.
type result struct {
	text, model string
	tags, loras []string
	liked       bool
	at          int64
}

func (r result) has(ref taste.Ref) bool {
	switch ref.Kind {
	case "words":
		return taste.Mentions(r.text, ref.ID)
	case "tags":
		return taste.HasFold(r.tags, ref.ID) || taste.Mentions(r.text, ref.ID)
	case "models":
		return r.model == ref.ID
	case "loras":
		return taste.HasFold(r.loras, ref.ID)
	}
	return false
}

// verdictTeaches excludes media whose latest verdict was recorded with Taste off (such as a Dream
// like while Dream taste is off or in a local-taste project).
const verdictTeaches = "coalesce((SELECT teaches FROM media_verdicts WHERE media_id=m.id ORDER BY id DESC LIMIT 1), 1) != 0"

func readResults(ctx context.Context, tx *sql.Tx, account int64, where string, limit int) ([]result, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.prompt,m.title,m.tags,m.model,(SELECT json_group_array(name) FROM media_loras WHERE media_id=m.id),
		m.verdict='star',m.created_at FROM media m WHERE m.account_id=? AND m.deleted_at IS NULL AND `+where+` ORDER BY m.id DESC LIMIT ?`, account, limit)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (r result, err error) {
		var prompt, title, tags, loras string
		if err := rows.Scan(&prompt, &title, &tags, &r.model, &loras, &r.liked, &r.at); err != nil {
			return r, err
		}
		_ = json.Unmarshal([]byte(tags), &r.tags)
		r.text = strings.TrimSpace(cmp.Or(prompt, title) + "\n" + strings.Join(r.tags, ", "))
		return r, json.Unmarshal([]byte(loras), &r.loras)
	})
}

// tidying is what one look for tidy-ups reads.
type tidying struct {
	p       Preferences
	asks    []Ask
	entries []entry
	judged  []result
	made    []result
	seen    map[string]int64
	now     time.Time
	facts   taste.Facts
	loras   library.LoRAs
	// vectors are the entries' phrases' embeddings by lower-case phrase, none without an embedding model.
	vectors map[string][]float32
}

// judging counts the judged results that have an entry's reference, and those liked.
func (t *tidying) judging(e entry) (with, liked int) {
	for _, r := range t.judged {
		if r.has(e.ref) {
			with++
			if r.liked {
				liked++
			}
		}
	}
	return with, liked
}

// alike reports whether two entries' phrases say the same: the same words, or embeddings alike.
func (t *tidying) alike(a, b entry) bool {
	if taste.Key(a.ref.ID) == taste.Key(b.ref.ID) {
		return true
	}
	va, vb := t.vectors[strings.ToLower(a.ref.ID)], t.vectors[strings.ToLower(b.ref.ID)]
	return len(va) > 0 && len(va) == len(vb) && cosine(va, vb) >= sameMeaning
}

func cosine(a, b []float32) float64 {
	var dot float64
	for i := range a {
		dot += float64(a[i]) * float64(b[i])
	}
	return dot
}

// candidates are the tidy-ups found without a text model, most needed first: what has gone, what
// repeats or contradicts another, what has become a rule or stopped being one, then what matches
// nothing.
func (t *tidying) candidates() []Suggestion {
	var out []Suggestion
	add := func(kind, key, title, why string, evidence int, c Change) {
		out = append(out, Suggestion{Kind: kind, key: key, Title: title, Why: why, evidence: evidence, Change: c})
	}
	// Gone models and LoRAs, while the catalogue and Library could be read.
	for _, e := range t.entries {
		gone := false
		switch e.ref.Kind {
		case "models":
			_, known := t.facts.Families[e.ref.ID]
			gone = len(t.facts.Families) > 0 && !known && t.facts.Family(e.ref.ID) != radiance.CloudFamily
		case "loras":
			_, known := t.loras[e.ref.ID]
			gone = len(t.loras) > 0 && !known
		}
		if gone {
			var c Change
			e.remove(&c)
			what := map[string]string{"models": "model", "loras": "LoRA"}[e.ref.Kind]
			add("remove", "gone:"+e.key(), "Remove "+e.name(), "That "+what+" is no longer in Studio.", 1, c)
		}
	}
	// Repeats and contradictions among words and tags; a learnt one goes before the person's own.
	words := slices.DeleteFunc(slices.Clone(t.entries), func(e entry) bool { return !e.words() })
	gone := map[string]bool{}
	for i, a := range words {
		for _, b := range words[i+1:] {
			if gone[a.key()] || gone[b.key()] || !t.alike(a, b) {
				continue
			}
			// The later of two, a learnt one before the person's own.
			drop, keep := b, a
			if a.ask != nil && b.ask == nil {
				drop, keep = a, b
			}
			var c Change
			if a.side == b.side {
				if drop.ref.Always != keep.ref.Always || drop.ref.Never != keep.ref.Never {
					continue
				}
				drop.remove(&c)
				add("remove", "same:"+drop.key(), "Remove "+drop.name(), "It says the same as "+keep.name()+".", 1, c)
			} else {
				// The side the verdicts go against goes.
				with, liked := t.judging(a)
				drop, keep = a, b
				if (a.side == "likes") == (with > 0 && 2*liked >= with) {
					drop, keep = b, a
				}
				drop.remove(&c)
				side := map[string]string{"likes": "Likes", "dislikes": "Dislikes"}[keep.side]
				add("remove", "contradicts:"+drop.key(), "Remove "+drop.name(), "It contradicts "+keep.name()+" in your "+side+".", max(with, 1), c)
			}
			gone[drop.key()] = true
		}
	}
	// Rules from verdicts held firmly, and rules the verdicts go against, the best evidenced first.
	rules := len(out)
	for _, e := range words {
		if gone[e.key()] {
			continue
		}
		with, liked := t.judging(e)
		least := judgedLeast
		if e.ask != nil {
			least = judgedLearnt
		}
		if with < least {
			continue
		}
		share := float64(liked) / float64(with)
		var c Change
		s := c.side(e.side)
		switch {
		case e.side == "likes" && !e.ref.Always && share >= ruleShare:
			ref := taste.Ref{Kind: e.ref.Kind, ID: e.ref.ID, Always: true}
			if e.ask == nil {
				s.Remove = append(s.Remove, e.ref)
			}
			s.Add = append(s.Add, ref)
			add("always", "always:"+e.key(), "Always Include "+e.name(), fmt.Sprintf("You liked %d of the %d results with it.", liked, with), with, c)
		case e.side == "dislikes" && !e.ref.Never && 1-share >= ruleShare:
			s.Remove, s.Add = []taste.Ref{e.ref}, []taste.Ref{{Kind: e.ref.Kind, ID: e.ref.ID, Never: true}}
			add("never", "never:"+e.key(), "Never Include "+e.name(), fmt.Sprintf("You disliked %d of the %d results with it.", with-liked, with), with, c)
		case e.side == "likes" && e.ref.Always && share < looseShare:
			s.Remove, s.Add = []taste.Ref{e.ref}, []taste.Ref{{Kind: e.ref.Kind, ID: e.ref.ID}}
			add("loosen", "loosen:"+e.key(), "Stop Always Including "+e.name(), fmt.Sprintf("You liked only %d of the %d results with it.", liked, with), with, c)
		case e.side == "dislikes" && e.ref.Never && share >= looseShare:
			if e.ask != nil {
				e.remove(&c)
			} else {
				s.Remove, s.Add = []taste.Ref{e.ref}, []taste.Ref{{Kind: e.ref.Kind, ID: e.ref.ID}}
			}
			add("loosen", "loosen:"+e.key(), "Allow "+e.name()+" Again", fmt.Sprintf("You liked %d of the %d results with it.", liked, with), with, c)
		}
	}
	slices.SortStableFunc(out[rules:], func(a, b Suggestion) int { return cmp.Compare(b.evidence, a.evidence) })
	// Likes that match nothing made lately.
	for _, e := range words {
		if e.side != "likes" || e.ref.Always || gone[e.key()] {
			continue
		}
		within := unmatchedFor
		if e.ask != nil {
			within = unmatchedLearnt
		}
		since := t.now.Add(-within).UnixMilli()
		if seen, ok := t.seen[e.key()]; !ok || seen > since {
			continue
		}
		made, matched := 0, false
		for _, r := range t.made {
			if r.at >= since {
				made++
				matched = matched || r.has(e.ref)
			}
		}
		if made >= unmatchedLeast && !matched {
			var c Change
			e.remove(&c)
			add("remove", "unmatched:"+e.key(), "Remove "+e.name(), fmt.Sprintf("Nothing you made in the last %d days had it.", int(within.Hours()/24)), made, c)
		}
	}
	return out
}

// generalising asks the text model for one wider entry in place of several narrow ones on a side
// that share an idea, or none. Only plain words and tags, not rules, generalise.
func (s *service) generalising(ctx context.Context, a store.Account, t *tidying, side string) (Suggestion, bool, error) {
	var narrow []entry
	for _, e := range t.entries {
		if e.side == side && e.words() && !e.ref.Always && !e.ref.Never {
			narrow = append(narrow, e)
		}
	}
	if len(narrow) < generaliseLeast {
		return Suggestion{}, false, nil
	}
	var list strings.Builder
	for i, e := range narrow {
		fmt.Fprintf(&list, "%d. %s\n", i+1, e.ref.ID)
	}
	// What they dislike is no request.
	if side == "likes" && safety.Refused(list.String()) {
		return Suggestion{}, false, nil
	}
	what := map[string]string{"likes": "likes", "dislikes": "dislikes"}[side]
	instruction := prompts.Lines("These are entries a person "+what+" in pictures, numbered. Only if at least three of them are narrow cases of one clear idea (such as \"red wool coat\", \"long green coat\" and \"trench coat\", which are all \"long coats\"), name that idea in a short, wider phrase of at most four words that covers them all; otherwise reply {\"skip\":true}.",
		prompts.JSON(`{"phrase": "<the wider phrase>", "replaces": [<numbers>]}`),
		"Write the phrase in American English.", prompts.Data("the entries")) + "\n" + list.String()
	reply, err := askWriter(ctx, s, a, instruction, func(r *struct {
		Skip     bool
		Phrase   string
		Replaces []int
	}) string {
		if r.Skip {
			return ""
		}
		if strings.TrimSpace(r.Phrase) == "" || len([]rune(r.Phrase)) > maxPhrase {
			return `Your reply had no usable "phrase".`
		}
		distinct := 0
		seen := map[string]bool{}
		for _, n := range r.Replaces {
			if n >= 1 && n <= len(narrow) && !seen[narrow[n-1].key()] {
				seen[narrow[n-1].key()] = true
				distinct++
			}
		}
		if distinct < generaliseLeast {
			return `Name at least three distinct entry numbers in "replaces", or reply {"skip":true}.`
		}
		return ""
	})
	if errors.Is(err, radiance.ErrUnusable) || err == nil && reply.Skip {
		return Suggestion{}, false, nil
	}
	if err != nil {
		return Suggestion{}, false, err
	}
	phrase := strings.Join(strings.Fields(reply.Phrase), " ")
	var replaced []entry
	for _, n := range reply.Replaces {
		if n >= 1 && n <= len(narrow) && !slices.ContainsFunc(replaced, func(e entry) bool { return e.key() == narrow[n-1].key() }) {
			replaced = append(replaced, narrow[n-1])
		}
	}
	// A wider phrase already on the list, other than one it replaces, is no tidy-up.
	exists := slices.ContainsFunc(t.entries, func(e entry) bool {
		return e.words() && taste.Key(e.ref.ID) == taste.Key(phrase) && !slices.ContainsFunc(replaced, func(r entry) bool { return r.key() == e.key() })
	})
	if len(replaced) < generaliseLeast || exists {
		return Suggestion{}, false, nil
	}
	var c Change
	var names, keys []string
	for _, e := range replaced {
		e.remove(&c)
		names, keys = append(names, e.name()), append(keys, e.key())
	}
	sc := c.side(side)
	sc.Add = append(sc.Add, taste.Ref{Kind: "words", ID: phrase})
	slices.Sort(keys)
	return Suggestion{Kind: "generalise", key: "generalise:" + strings.Join(keys, "|"), Title: "Generalise to " + quote(phrase),
		Why: "Replaces " + andList(names) + ".", evidence: len(replaced), Change: c}, true, nil
}

func andList(items []string) string {
	if len(items) < 2 {
		return strings.Join(items, "")
	}
	return strings.Join(items[:len(items)-1], ", ") + " and " + items[len(items)-1]
}

// askWriter has the assistant model answer an instruction in a JSON object, read into T and
// checked by check (radiance.Write).
func askWriter[T any](ctx context.Context, s *service, a store.Account, instruction string, check func(*T) string) (T, error) {
	ctx = radiance.WithJob(radiance.WithBackground(ctx), "taste-tidy")
	ask := s.write
	if ask == nil {
		models, err := s.Radiance.Catalogue(ctx, s.Store, a)
		if err != nil {
			return *new(T), err
		}
		ctx = s.PreferUncensored(ctx, a)
		ask = func(ctx context.Context, messages []radiance.ChatMessage) (string, error) {
			return s.assistantReply(ctx, models, messages)
		}
	}
	return radiance.Write(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction}}, ask, check)
}

// assistantReply answers with the cloud assistant model, else a chat model open on Radiance.
func (s *service) assistantReply(ctx context.Context, models []radiance.Model, messages []radiance.ChatMessage) (string, error) {
	if model, _ := s.Assistant.For(ctx); radiance.CloudModel(model) {
		if reply, ok, err := s.Assistant.AskCloud(radiance.Fit(ctx, radiance.Model{ID: model}), messages); err != nil || ok {
			return reply, err
		}
	}
	model, ok := s.Assistant.Local(ctx, models, "", false)
	if !ok {
		return "", radiance.ErrUnusable
	}
	reply, err := s.Radiance.Chat(radiance.FitTo(ctx, models, model), model, messages, nil, nil)
	return radiance.WithoutThinking(reply.Content), err
}

// preview counts the results a change would have changed: those lacking a word it makes always,
// and those with anything else it adds, removes or forgets.
func preview(c Change, results []result) int {
	var always, touched []taste.Ref
	for _, sc := range []SideChange{c.Likes, c.Dislikes} {
		for _, r := range sc.Add {
			was := slices.ContainsFunc(sc.Remove, func(o taste.Ref) bool { return o.Same(r) && o.Always })
			if r.Always && !was {
				always = append(always, r)
			} else {
				touched = append(touched, r)
			}
		}
		touched = append(touched, sc.Remove...)
	}
	for _, p := range c.Forget {
		touched = append(touched, taste.Ref{Kind: "words", ID: p.Phrase})
	}
	n := 0
	for _, r := range results[:min(len(results), previewOf)] {
		if slices.ContainsFunc(always, func(ref taste.Ref) bool { return !r.has(ref) }) || slices.ContainsFunc(touched, r.has) {
			n++
		}
	}
	return n
}

// phraseVectors are the embeddings of phrases by lower-case phrase, cached beside the items'.
func (s *service) phraseVectors(ctx context.Context, account int64, phrases []string) (map[string][]float32, error) {
	out := map[string][]float32{}
	if s.embedder == nil || len(phrases) == 0 {
		return out, nil
	}
	key := func(phrase string) string {
		return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{"phrase", s.model, phrase}, "\x00"))))
	}
	byKey := map[string]string{}
	for _, phrase := range phrases {
		byKey[key(strings.ToLower(phrase))] = strings.ToLower(phrase)
	}
	keys, _ := json.Marshal(slices.Collect(func(yield func(string) bool) {
		for k := range byKey {
			if !yield(k) {
				return
			}
		}
	}))
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT key,value FROM taste_vectors WHERE account_id=? AND key IN (SELECT value FROM json_each(?))", account, string(keys))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			var raw []byte
			if err := rows.Scan(&k, &raw); err != nil {
				return err
			}
			out[byKey[k]] = store.DecodeVector(raw)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	var missing []string
	for _, phrase := range byKey {
		if _, ok := out[phrase]; !ok {
			missing = append(missing, phrase)
		}
	}
	if len(missing) == 0 {
		return out, nil
	}
	slices.Sort(missing)
	vectors := make([][]float64, 0, len(missing))
	for batch := range slices.Chunk(missing, 64) {
		var chunk [][]float64
		embed := func(ctx context.Context) (err error) {
			chunk, err = s.Embed(ctx, s.model, batch)
			return err
		}
		if s.Background != nil {
			err = s.Background.Do(ctx, radiance.Embedding, s.model, embed)
		} else {
			err = embed(ctx)
		}
		if err != nil || len(chunk) != len(batch) {
			// Without embeddings, phrases are compared by their words alone.
			return out, nil
		}
		vectors = append(vectors, chunk...)
	}
	return out, s.Store.Write(ctx, func(tx *sql.Tx) error {
		for i, phrase := range missing {
			var norm float64
			for _, v := range vectors[i] {
				norm = math.Hypot(norm, v)
			}
			unit := make([]float32, len(vectors[i]))
			for j, v := range vectors[i] {
				if norm > 0 {
					unit[j] = float32(v / norm)
				}
			}
			out[phrase] = unit
			if _, err := tx.ExecContext(ctx, "INSERT OR REPLACE INTO taste_vectors VALUES (?,?,?)", account, key(phrase), store.EncodeVector(unit)); err != nil {
				return err
			}
		}
		return nil
	})
}

// aliasAsks has each requested phrase not yet checked count towards one already learnt or one of
// the person's own entries that means the same, the strongest first, so learning widens what is
// there instead of adding beside it.
func (s *service) aliasAsks(ctx context.Context, account int64, p Preferences, vectors map[string][]float32) error {
	if len(vectors) == 0 {
		return nil
	}
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT a.kind,a.key,max(a.phrase),al.into_key IS NOT NULL FROM taste_asks a
			LEFT JOIN taste_ask_aliases al ON al.account_id=a.account_id AND al.kind=a.kind AND al.key=a.key
			WHERE a.account_id=? GROUP BY a.kind,a.key ORDER BY sum(a.weight) DESC,max(a.id)`, account)
		if err != nil {
			return err
		}
		type phrase struct {
			kind, key, text string
			checked         bool
		}
		all, err := store.Collect(rows, func(rows *sql.Rows) (ph phrase, err error) {
			return ph, rows.Scan(&ph.kind, &ph.key, &ph.text, &ph.checked)
		})
		if err != nil {
			return err
		}
		// What a new phrase may join: the person's own words and tags, and phrases checked before it.
		type target struct {
			kind, key string
			vector    []float32
		}
		var targets []target
		for _, side := range []struct {
			kind string
			refs []taste.Ref
		}{{want, p.Likes.Refs}, {avoid, p.Dislikes.Refs}} {
			for _, r := range side.refs {
				if v := vectors[strings.ToLower(r.ID)]; (r.Kind == "words" || r.Kind == "tags") && len(v) > 0 {
					targets = append(targets, target{side.kind, taste.Key(r.ID), v})
				}
			}
		}
		for _, ph := range all {
			v := vectors[strings.ToLower(ph.text)]
			if ph.checked || len(v) == 0 {
				if len(v) > 0 {
					targets = append(targets, target{ph.kind, ph.key, v})
				}
				continue
			}
			into := ph.key
			best := sameMeaning
			for _, t := range targets {
				if t.kind == ph.kind && t.key != ph.key && len(t.vector) == len(v) {
					if score := cosine(t.vector, v); score >= best {
						into, best = t.key, score
					}
				}
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO taste_ask_aliases VALUES (?,?,?,?) ON CONFLICT DO NOTHING", account, ph.kind, ph.key, into); err != nil {
				return err
			}
			if into == ph.key {
				targets = append(targets, target{ph.kind, ph.key, v})
			}
		}
		return nil
	})
}

// askPhrases are the requested phrases, those not yet checked for a meaning they share first, at most limit.
func askPhrases(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT max(a.phrase) FROM taste_asks a WHERE a.account_id=?1
		GROUP BY a.kind,a.key ORDER BY EXISTS(SELECT 1 FROM taste_ask_aliases al WHERE al.account_id=?1 AND al.kind=a.kind AND al.key=a.key),
		sum(a.weight) DESC LIMIT ?2`, account, limit)
	if err != nil {
		return nil, err
	}
	return store.Collect(rows, func(rows *sql.Rows) (s string, err error) { return s, rows.Scan(&s) })
}
