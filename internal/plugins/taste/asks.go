package taste

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// An Ask is something the person keeps asking for ("want") or keeps asking Studio to leave out
// ("avoid"), learnt from Count requests. A learnt avoidance is a rule everywhere, as a dislike
// marked never is, until the person removes it; one they removed is never learnt again.
type Ask struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Phrase string `json:"phrase"`
	Count  int    `json:"count"`
	// Suggested is an avoidance only Dream's passes or Browse's hidden items suggest, which
	// becomes a rule only once the person confirms it as a dislike marked never.
	Suggested bool `json:"suggested,omitempty"`
	key       string
}

// visual reports whether the phrase names something a picture can show, rather than only asking for
// variety or speaking of the request.
func (a Ask) visual() bool {
	list := tokens(a.Phrase)
	return !slices.ContainsFunc(list, func(w string) bool { return meta[w] && !slices.Contains(variety, w) }) &&
		slices.ContainsFunc(list, func(w string) bool { return !noise[w] && !slices.Contains(variety, w) })
}

const (
	want  = "want"
	avoid = "avoid"
)

const (
	// learntAfter is the weight of requests that makes a pattern; a request a person made
	// themselves weighs 1.
	learntAfter = 3
	// inferredWeight is how much one that Chat's own negative prompts or a Dream pass suggest weighs.
	inferredWeight = .5
	// maxAsks is how many patterns of each kind Taste uses and shows, strongest first.
	maxAsks = 20
	// askedWithin is how long an unfinished pattern waits for its next request.
	askedWithin = 90 * 24 * time.Hour
	// readJobs is how many jobs one pass reads requests from.
	readJobs = 200
)

// Asks lists what account keeps asking for or against. What only Dream's passes and items hidden in
// Browse suggest to avoid is left out while anything in the gallery they haven't disliked is tagged
// with it.
func Asks(ctx context.Context, tx *sql.Tx, account int64) ([]Ask, error) {
	// A phrase aliased to another counts towards it, which keeps its own phrase.
	rows, err := tx.QueryContext(ctx, `SELECT id,kind,key,phrase,count,asked=0 AND kind='avoid' FROM (
			SELECT max(a.id) AS id,a.kind,coalesce(al.into_key,a.key) AS key,
				coalesce((SELECT b.phrase FROM taste_asks b WHERE b.account_id=?1 AND b.kind=a.kind
					AND b.key=coalesce(al.into_key,a.key) ORDER BY b.id DESC LIMIT 1),a.phrase) AS phrase,
				count(*) AS count,sum(a.weight) AS weight,
				sum(a.source NOT LIKE 'dream:%' AND a.source NOT LIKE 'browse:%') AS asked
			FROM taste_asks a LEFT JOIN taste_ask_aliases al ON al.account_id=a.account_id AND al.kind=a.kind AND al.key=a.key
			WHERE a.account_id=?1 GROUP BY a.kind,coalesce(al.into_key,a.key) HAVING sum(a.weight)>=?2
		) l WHERE NOT EXISTS (SELECT 1 FROM taste_dismissed d WHERE d.account_id=?1 AND d.kind=l.kind AND d.key=l.key)
		AND (asked>0 OR kind='want' OR NOT EXISTS (SELECT 1 FROM media_tags t JOIN media m ON m.id=t.media_id
			WHERE t.account_id=?1 AND t.tag=l.phrase AND m.hidden=0 AND m.verdict<>'hide'))
		ORDER BY weight DESC,id DESC`, account, learntAfter)
	if err != nil {
		return nil, err
	}
	all, err := database.Collect(rows, func(rows *sql.Rows) (a Ask, err error) {
		return a, rows.Scan(&a.ID, &a.Kind, &a.key, &a.Phrase, &a.Count, &a.Suggested)
	})
	counts := map[string]int{}
	return slices.DeleteFunc(all, func(a Ask) bool {
		counts[a.Kind]++
		return counts[a.Kind] > maxAsks
	}), err
}

func phrasesOf(asks []Ask, kind string) []string {
	var out []string
	for _, a := range asks {
		if a.Kind == kind {
			out = append(out, a.Phrase)
		}
	}
	return out
}

// effective is the account's preferences with each learnt avoidance as a dislike marked never,
// unless the person already likes or dislikes it themselves or only Dream suggests it.
func effective(ctx context.Context, tx *sql.Tx, account int64) (Preferences, []Ask, error) {
	p, err := readPreferences(ctx, tx, account)
	if err != nil {
		return p, nil, err
	}
	asks, err := Asks(ctx, tx, account)
	if err != nil {
		return p, nil, err
	}
	asks = slices.DeleteFunc(asks, func(a Ask) bool {
		return slices.ContainsFunc(slices.Concat(p.Likes.Refs, p.Dislikes.Refs), func(r taste.Ref) bool {
			return (r.Kind == "words" || r.Kind == "tags") && taste.Key(r.ID) == a.key
		})
	})
	for _, a := range asks {
		if a.Kind == avoid && !a.Suggested && a.visual() {
			p.Dislikes.Refs = append(p.Dislikes.Refs, taste.Ref{Kind: "words", ID: a.Phrase, Never: true})
		}
	}
	return p, asks, nil
}

// record counts a request once for each phrase it names, however often its source is read. The
// person asking for what they avoided before, or the other way round, starts that pattern over.
func record(ctx context.Context, tx *sql.Tx, account int64, source string, at int64, weight float64, kind string, phrases []string) error {
	for _, phrase := range phrases {
		key := taste.Key(phrase)
		if key == "" {
			continue
		}
		if weight == 1 {
			if _, err := tx.ExecContext(ctx, "DELETE FROM taste_asks WHERE account_id=? AND kind<>? AND key=? AND source<>?", account, kind, key, source); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO taste_asks(account_id,kind,key,phrase,source,weight,created_at) VALUES (?,?,?,?,?,?,?)
			ON CONFLICT DO NOTHING`, account, kind, key, phrase, source, weight, at); err != nil {
			return err
		}
	}
	if len(phrases) == 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM taste_asks WHERE account_id=?1 AND (kind,key) IN (SELECT kind,key FROM taste_asks
		WHERE account_id=?1 GROUP BY kind,key HAVING sum(weight)<?2 AND max(created_at)<?3)`, account, learntAfter, time.Now().Add(-askedWithin).UnixMilli())
	return err
}

// learning runs write and reports whether it changed what account keeps asking for.
func learning(ctx context.Context, tx *sql.Tx, account int64, write func() error) (bool, error) {
	before, err := Asks(ctx, tx, account)
	if err != nil {
		return false, err
	}
	if err := write(); err != nil {
		return false, err
	}
	after, err := Asks(ctx, tx, account)
	same := func(a, b Ask) bool { return a.Kind == b.Kind && a.key == b.key && a.Count == b.Count }
	return !slices.EqualFunc(before, after, same), err
}

// Heard learns from a request in the person's own words, such as a chat message or a change to a
// picture. Source names the request, so reading it again counts nothing. It reports whether what
// they keep asking for changed.
func Heard(ctx context.Context, db *store.Store, account int64, source, text string) (changed bool, err error) {
	avoided, wanted := requested(text)
	if len(avoided)+len(wanted) == 0 {
		return false, nil
	}
	now := time.Now().UnixMilli()
	err = db.Write(ctx, func(tx *sql.Tx) (err error) {
		changed, err = learning(ctx, tx, account, func() error {
			if err := record(ctx, tx, account, source, now, 1, avoid, avoided); err != nil {
				return err
			}
			return record(ctx, tx, account, source, now, 1, want, wanted)
		})
		return err
	})
	return changed, err
}

func passSource(card int64) string { return fmt.Sprintf("dream:%d", card) }

// shownTags are the tags of an account's media, in turn.
func shownTags(ctx context.Context, tx *sql.Tx, account int64, media []int64) ([]string, error) {
	var tags []string
	for _, id := range media {
		rows, err := tx.QueryContext(ctx, "SELECT tag FROM media_tags WHERE media_id=? AND account_id=?", id, account)
		if err != nil {
			return nil, err
		}
		list, err := database.Collect(rows, func(rows *sql.Rows) (tag string, err error) { return tag, rows.Scan(&tag) })
		if err != nil {
			return nil, err
		}
		tags = append(tags, list...)
	}
	return tags, nil
}

// RecordPass learns from results a Dream card passed as not their taste: what their tags show.
func RecordPass(ctx context.Context, tx *sql.Tx, account, card int64, media []int64) error {
	tags, err := shownTags(ctx, tx, account, media)
	if err != nil {
		return err
	}
	return record(ctx, tx, account, passSource(card), time.Now().UnixMilli(), inferredWeight, avoid, tags)
}

// RecordJudged learns from an item outside Studio that was saved (liked) or hidden: what its
// prompt, title or tags describe, for half, as wanted or as a suggestion to leave out.
func RecordJudged(ctx context.Context, tx *sql.Tx, account int64, source, prompt string, liked bool) error {
	if err := ForgetJudged(ctx, tx, account, source); err != nil {
		return err
	}
	shown := browsedPhrases(prompt)
	kind := avoid
	if liked {
		kind = want
	}
	return record(ctx, tx, account, source, time.Now().UnixMilli(), inferredWeight, kind, shown)
}

// ForgetJudged takes back what an outside item taught, once it is unsaved or unhidden.
func ForgetJudged(ctx context.Context, tx *sql.Tx, account int64, source string) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM taste_asks WHERE account_id=? AND source=?", account, source)
	return err
}

// Browsed lists the latest outside items account saved that taught Taste, newest first: each
// item's site and the phrases its prompt describes.
func Browsed(ctx context.Context, tx *sql.Tx, account int64, sites []string, limit int) ([]taste.Browsed, error) {
	from, err := json.Marshal(sites)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT source,json_group_array(phrase),max(created_at) FROM taste_asks
		WHERE account_id=? AND kind='want' AND EXISTS (SELECT 1 FROM json_each(?) WHERE source LIKE 'browse:'||value||':%') GROUP BY source ORDER BY max(created_at) DESC LIMIT ?`, account, string(from), limit)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (b taste.Browsed, err error) {
		var source, phrases string
		if err := rows.Scan(&source, &phrases, &b.At); err != nil {
			return b, err
		}
		b.Site = strings.Split(source, ":")[1]
		return b, json.Unmarshal([]byte(phrases), &b.Phrases)
	})
}

// ForgetPass takes back what a Dream card's pass taught, but for what the media in except show.
func ForgetPass(ctx context.Context, tx *sql.Tx, account, card int64, except ...int64) error {
	tags, err := shownTags(ctx, tx, account, except)
	if err != nil {
		return err
	}
	keys := make([]string, len(tags))
	for i, tag := range tags {
		keys[i] = taste.Key(tag)
	}
	kept, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM taste_asks WHERE account_id=? AND source=? AND key NOT IN (SELECT value FROM json_each(?))",
		account, passSource(card), string(kept))
	return err
}

// hear reads the requests in jobs people queued since it last read them: what their own prompts
// describe and leave out, and what negative prompts add to their model's default. Chat writes its
// jobs' prompts itself, as it does Iterate's steps (their sets run "step:" or "vary:"), so only
// their negative prompts count, for half. A day's jobs count once for each
// phrase, so trying one prompt over and over isn't a lasting preference.
func (s *service) hear(ctx context.Context) (bool, error) {
	type request struct {
		id, account, at                          int64
		origin, action, prompt, negative, preset string
		written                                  bool
	}
	var jobs []request
	var cursor, maxSeen int64
	changed := map[int64]bool{}
	read := func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT job_id FROM taste_jobs_read").Scan(&cursor); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT coalesce(max(id), 0) FROM jobs WHERE id>?", cursor).Scan(&maxSeen); err != nil {
			return err
		}
		if maxSeen <= cursor {
			jobs = nil
			return nil
		}
		rows, err := tx.QueryContext(ctx, `SELECT j.id,j.account_id,j.created_at,j.origin,j.action,j.prompt,j.negative_prompt,
			coalesce((SELECT i.data->>'$.defaults.negative_prompt' FROM library_items i WHERE i.owner_id=0 AND i.kind='models' AND i.id=j.model),''),
			j.origin_ref LIKE 'trail:%' AND EXISTS (SELECT 1 FROM sets s WHERE s.id=j.set_id AND (s.origin_ref LIKE 'step:%' OR s.origin_ref LIKE 'vary:%'))
			FROM jobs j WHERE j.id>? AND j.origin IN ('composer','chat') AND j.kind IN ('image','video')
			ORDER BY j.id LIMIT ?`, cursor, readJobs)
		if err != nil {
			return err
		}
		jobs, err = database.Collect(rows, func(rows *sql.Rows) (r request, err error) {
			return r, rows.Scan(&r.id, &r.account, &r.at, &r.origin, &r.action, &r.prompt, &r.negative, &r.preset, &r.written)
		})
		return err
	}
	// Most wakes find no new job, which needs no write.
	if err := s.Store.Read(ctx, read); err != nil || maxSeen <= cursor {
		return false, err
	}
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := read(tx); err != nil || maxSeen <= cursor {
			return err
		}
		byAccount := map[int64][]request{}
		for _, r := range jobs {
			byAccount[r.account] = append(byAccount[r.account], r)
		}
		for account, own := range byAccount {
			differs, err := learning(ctx, tx, account, func() error {
				for _, r := range own {
					source := r.origin + ":" + time.UnixMilli(r.at).UTC().Format(time.DateOnly)
					avoided, wanted := unwanted(r.negative, r.preset), []string(nil)
					weight := inferredWeight
					if r.origin == provenance.OriginComposer && !r.written {
						weight = 1
						left, shown := described(r.prompt)
						if r.action != "" {
							left, shown = requested(r.prompt)
						}
						avoided, wanted = append(avoided, left...), shown
					}
					if err := record(ctx, tx, account, source, r.at, weight, want, wanted); err != nil {
						return err
					}
					if err := record(ctx, tx, account, source, r.at, weight, avoid, avoided); err != nil {
						return err
					}
				}
				return nil
			})
			if err != nil {
				return err
			}
			changed[account] = differs
		}
		next := maxSeen
		if len(jobs) == readJobs {
			next = jobs[len(jobs)-1].id
		}
		_, err := tx.ExecContext(ctx, "UPDATE taste_jobs_read SET job_id=?", next)
		return err
	})
	if err != nil {
		return false, err
	}
	for account, differs := range changed {
		if differs {
			plugin.TasteChanged.Publish(s.Publish, account, plugin.TasteChange{Action: "asks"})
		}
	}
	return len(jobs) > 0, nil
}

type askNamed struct {
	ID int64 `json:"-" path:"id" label:"pattern"`
}

// dismissAsk removes a learnt pattern for good.
func (s *service) dismissAsk(ctx context.Context, a accounts.Account, in askNamed) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var kind, key string
		if err := tx.QueryRowContext(ctx, `SELECT a.kind,coalesce(al.into_key,a.key) FROM taste_asks a
			LEFT JOIN taste_ask_aliases al ON al.account_id=a.account_id AND al.kind=a.kind AND al.key=a.key
			WHERE a.id=? AND a.account_id=?`, in.ID, a.ID).Scan(&kind, &key); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO taste_dismissed VALUES (?,?,?) ON CONFLICT DO NOTHING", a.ID, kind, key); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM taste_asks WHERE account_id=?1 AND kind=?2 AND (key=?3
			OR key IN (SELECT key FROM taste_ask_aliases WHERE account_id=?1 AND kind=?2 AND into_key=?3))`, a.ID, kind, key)
		return err
	})
	if err == nil {
		plugin.TasteChanged.Publish(s.Publish, a.ID, plugin.TasteChange{Action: "asks"})
	}
	return plugin.None{}, plugin.Missing(err, notFound)
}
