package tidy

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/llm/naming"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Next looks for tidy-ups for one account due a look, reporting whether it looked and when the
// next is due. An account is due tidyGap after its last look once it has a taste of its own or
// learnt patterns.
func (s *Service) Next(ctx context.Context) (bool, time.Time, error) {
	var account int64
	var due *int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `SELECT a.id,coalesce(r.ran_at,0)+? FROM accounts a LEFT JOIN taste_tidy_runs r ON r.account_id=a.id
			WHERE a.disabled=0 AND a.deleted=0 AND a.id IN (SELECT account_id FROM taste_profiles UNION SELECT account_id FROM taste_asks)
			ORDER BY coalesce(r.ran_at,0) LIMIT 1`, tidyGap.Milliseconds()).Scan(&account, &due)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil || due == nil {
		return false, time.Time{}, err
	}
	if at := time.UnixMilli(*due); at.After(time.Now()) {
		return false, at, nil
	}
	err = s.tidy(ctx, account)
	if err != nil && ctx.Err() == nil {
		slog.Warn("Taste tidy-ups", "account", account, "error", err)
	}
	// A failed look waits for the next turn too, rather than retrying at once.
	return true, time.Time{}, errors.Join(ctx.Err(), s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_tidy_runs VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET ran_at=excluded.ran_at`,
			account, time.Now().UnixMilli())
		return err
	}))
}

// tidy looks for an account's tidy-ups and keeps those that are new, up to tidyWaiting waiting.
func (s *Service) tidy(ctx context.Context, account int64) error {
	t := &tidying{now: time.Now(), seen: map[string]int64{}}
	var phrases []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if t.p, err = preferences.Read(ctx, tx, account); err != nil {
			return err
		}
		if phrases, err = askPhrases(ctx, tx, account, aliasRead); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, r := range slices.Concat(t.p.Likes.Refs, t.p.Dislikes.Refs) {
		if r.Kind == "words" || r.Kind == "tags" {
			phrases = append(phrases, r.ID)
		}
	}
	// Without embeddings, phrases are compared by their words alone.
	if t.vectors, _, err = s.learnt.PhraseVectors(ctx, account, phrases); err != nil {
		return err
	}
	if err := s.aliasAsks(ctx, account, t.p, t.vectors); err != nil {
		return err
	}
	if s.Radiance != nil {
		if t.facts, err = learnt.ReadFacts(ctx, s.Services); err != nil {
			return err
		}
	}
	if t.loras, err = loras.Load(ctx, s.Store); err != nil {
		return err
	}
	t.names = map[string]map[string]string{"models": s.Store.Models.LibraryNames(ctx, "model"), "loras": s.Store.Models.LibraryNames(ctx, "lora")}
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if _, t.asks, err = preferences.Effective(ctx, tx, account); err != nil {
			return err
		}
		if t.judged, err = readResults(ctx, tx, account, "m.verdict IN ('star','hide') AND "+learnt.VerdictTeaches, judgedRead); err != nil {
			return err
		}
		if t.made, err = readResults(ctx, tx, account, "m.kind IN ('image','video')", madeRead); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT key,seen_at FROM taste_seen WHERE account_id=?", account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var key string
			var at int64
			if err := rows.Scan(&key, &at); err != nil {
				return err
			}
			t.seen[key] = at
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	t.entries = entries(t.p, t.asks)
	found := t.candidates()
	var waiting int
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM taste_suggestions WHERE account_id=? AND status='pending'", account).Scan(&waiting)
	}); err != nil {
		return err
	}
	// The text model is asked only while there is room for what it finds.
	if waiting+len(found) < tidyWaiting && s.writer.Ready() {
		a, err := s.Store.Accounts.EnabledAccount(ctx, account)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		for _, side := range []string{"likes", "dislikes"} {
			if err != nil {
				break
			}
			wider, ok, askErr := s.generalising(ctx, a, t, side)
			if askErr != nil {
				slog.Warn("Taste tidy-ups: generalising", "account", account, "error", askErr)
				break
			}
			if ok {
				found = append(found, wider)
			}
		}
	}
	for i := range found {
		found[i].Preview = preview(found[i].Change, t.made)
	}
	changed := false
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, asks, err := preferences.Effective(ctx, tx, account)
		if err != nil {
			return err
		}
		// Waiting ones whose entries changed since go.
		pending, err := ReadSuggestions(ctx, tx, account, "status='pending'")
		if err != nil {
			return err
		}
		for _, old := range pending {
			if !applies(p, asks, old.Change) {
				if _, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE id=?", old.ID); err != nil {
					return err
				}
				changed = true
			}
		}
		for _, sg := range found {
			var count, refused int
			if err := tx.QueryRowContext(ctx, `SELECT count(CASE WHEN status='pending' THEN 1 END),
				coalesce((SELECT max(evidence) FROM taste_suggestions WHERE account_id=?1 AND key=?2 AND status='refused'),0)
				FROM taste_suggestions WHERE account_id=?1`, account, sg.key).Scan(&count, &refused); err != nil {
				return err
			}
			if count >= tidyWaiting {
				break
			}
			var taken bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM taste_suggestions WHERE account_id=? AND key=? AND status<>'refused')",
				account, sg.key).Scan(&taken); err != nil {
				return err
			}
			// A refused one comes back only once its evidence doubles.
			if taken || refused > 0 && sg.evidence < 2*refused || !applies(p, asks, sg.Change) {
				continue
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM taste_suggestions WHERE account_id=? AND key=? AND status='refused'", account, sg.key); err != nil {
				return err
			}
			raw, err := json.Marshal(sg.Change)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `INSERT INTO taste_suggestions(account_id,kind,key,title,why,change,evidence,preview,created_at)
				VALUES (?,?,?,?,?,?,?,?,?)`, account, sg.Kind, sg.key, sg.Title, sg.Why, string(raw), sg.evidence, sg.Preview, time.Now().UnixMilli()); err != nil {
				return err
			}
			changed = true
		}
		// Each entry's first sighting, for what has matched nothing since.
		keys := []string{}
		for _, e := range t.entries {
			keys = append(keys, e.key())
		}
		list, _ := json.Marshal(keys)
		if _, err := tx.ExecContext(ctx, "DELETE FROM taste_seen WHERE account_id=? AND key NOT IN (SELECT value FROM json_each(?))", account, string(list)); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO taste_seen SELECT ?,value,? FROM json_each(?) WHERE true ON CONFLICT DO NOTHING", account, t.now.UnixMilli(), string(list))
		return err
	})
	if err == nil && changed {
		plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "suggestions"})
	}
	return err
}

// tidying is what one look for tidy-ups reads.
type tidying struct {
	p       preferences.Preferences
	asks    []preferences.Ask
	entries []entry
	judged  []result
	made    []result
	seen    map[string]int64
	now     time.Time
	facts   taste.Facts
	loras   loras.LoRAs
	// names are the Library's names of models and LoRAs, by a reference's kind and ID.
	names map[string]map[string]string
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
	return len(va) > 0 && len(va) == len(vb) && items.Dot(va, vb) >= sameMeaning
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
			gone = len(t.facts.Families) > 0 && !known && !t.facts.Cloud(e.ref.ID)
		case "loras":
			_, known := t.loras[e.ref.ID]
			gone = len(t.loras) > 0 && !known
		}
		if gone {
			var c Change
			e.remove(&c)
			what := map[string]string{"models": "model", "loras": "LoRA"}[e.ref.Kind]
			name := cmp.Or(t.names[e.ref.Kind][e.ref.ID], modelnames.FromID(e.ref.ID))
			add("remove", "gone:"+e.key(), "Remove "+quote(name), "That "+what+" is no longer in Studio.", 1, c)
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
				// A learnt dislike adds nothing to a rule that says the same.
				learnt := drop.ask != nil && drop.side == "dislikes"
				if !learnt && (drop.ref.Always != keep.ref.Always || drop.ref.Never != keep.ref.Never) {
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
			if e.ask == nil {
				s.Remove = append(s.Remove, e.ref)
			}
			s.Add = append(s.Add, taste.Ref{Kind: e.ref.Kind, ID: e.ref.ID, Never: true})
			add("never", "never:"+e.key(), "Never Include "+e.name(), fmt.Sprintf("You disliked %d of the %d results with it.", with-liked, with), with, c)
		case e.side == "likes" && e.ref.Always && share < looseShare:
			s.Remove, s.Add = []taste.Ref{e.ref}, []taste.Ref{{Kind: e.ref.Kind, ID: e.ref.ID}}
			add("loosen", "loosen:"+e.key(), "Stop Always Including "+e.name(), fmt.Sprintf("You liked only %d of the %d results with it.", liked, with), with, c)
		case e.side == "dislikes" && (e.ref.Never || e.ask != nil) && share >= looseShare:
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
func (s *Service) generalising(ctx context.Context, a accounts.Account, t *tidying, side string) (Suggestion, bool, error) {
	var narrow []entry
	for _, e := range t.entries {
		if e.side == side && e.words() && !e.ref.Always && !e.ref.Never {
			narrow = append(narrow, e)
		}
	}
	if len(narrow) < naming.WiderLeast {
		return Suggestion{}, false, nil
	}
	given := make([]naming.Narrow, len(narrow))
	for i, e := range narrow {
		given[i] = naming.Narrow{Key: e.key(), Text: e.ref.ID}
	}
	phrase, replaces, err := s.writer.Wider(ctx, a, side, given, phrases.MaxPhrase)
	if err != nil {
		return Suggestion{}, false, err
	}
	var replaced []entry
	for _, i := range replaces {
		replaced = append(replaced, narrow[i])
	}
	// A wider phrase already on the list, other than one it replaces, is no tidy-up.
	exists := slices.ContainsFunc(t.entries, func(e entry) bool {
		return e.words() && taste.Key(e.ref.ID) == taste.Key(phrase) && !slices.ContainsFunc(replaced, func(r entry) bool { return r.key() == e.key() })
	})
	if len(replaced) < naming.WiderLeast || exists {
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
