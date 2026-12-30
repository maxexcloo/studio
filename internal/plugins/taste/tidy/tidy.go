// Package tidy looks for tidy-ups of a person's likes, dislikes and learnt patterns, and keeps those they are
// yet to accept or refuse.
package tidy

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/writer"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Service finds tidy-ups and applies those a person accepts.
type Service struct {
	plugin.Services
	learnt *learnt.Service
	writer *writer.Service
}

func New(deps plugin.Services, learnt *learnt.Service, writer *writer.Service) *Service {
	return &Service{Services: deps, learnt: learnt, writer: writer}
}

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
	ask  *preferences.Ask
}

func (e entry) words() bool { return e.ref.Kind == "words" || e.ref.Kind == "tags" }

func (e entry) key() string {
	if e.ask != nil {
		return "ask:" + e.ask.Kind + ":" + e.ask.Key
	}
	if e.words() {
		return e.side + ":words:" + taste.Key(e.ref.ID)
	}
	return e.side + ":" + e.ref.Kind + ":" + strings.ToLower(e.ref.ID)
}

// remove is the change that takes the entry out.
func (e entry) remove(c *Change) {
	if e.ask != nil {
		c.Forget = append(c.Forget, Pattern{e.ask.Kind, e.ask.Key, e.ask.Phrase})
	} else {
		s := c.side(e.side)
		s.Remove = append(s.Remove, e.ref)
	}
}

func quote(phrase string) string { return "“" + phrase + "”" }

func (e entry) name() string { return quote(e.ref.ID) }

// entries lists the person's references and the learnt patterns not already theirs.
func entries(p preferences.Preferences, asks []preferences.Ask) []entry {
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
		if a.Kind == preferences.Avoid {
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

func readResults(ctx context.Context, tx *sql.Tx, account int64, where string, limit int) ([]result, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.prompt,m.title,m.tags,m.model,(SELECT json_group_array(name) FROM media_loras WHERE media_id=m.id),
		m.verdict='star',m.created_at FROM media m WHERE m.account_id=? AND m.deleted_at IS NULL AND `+where+` ORDER BY m.id DESC LIMIT ?`, account, limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (r result, err error) {
		var prompt, title, tags, loras string
		if err := rows.Scan(&prompt, &title, &tags, &r.model, &loras, &r.liked, &r.at); err != nil {
			return r, err
		}
		_ = json.Unmarshal([]byte(tags), &r.tags)
		r.text = strings.TrimSpace(cmp.Or(prompt, title) + "\n" + strings.Join(r.tags, ", "))
		return r, json.Unmarshal([]byte(loras), &r.loras)
	})
}

func andList(items []string) string {
	if len(items) < 2 {
		return strings.Join(items, "")
	}
	return strings.Join(items[:len(items)-1], ", ") + " and " + items[len(items)-1]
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
