package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

func storeSteps(list []suggesting.Step) string {
	data, _ := json.Marshal(slices.Concat([]suggesting.Step{}, list))
	return string(data)
}

func readSteps(data string) (list []suggesting.Step, err error) {
	err = json.Unmarshal([]byte(data), &list)
	for i := range list {
		// Older ones may start in lower case.
		list[i].Brief = suggesting.Brief(list[i].Brief)
	}
	return list, err
}

// recall brings the next steps saved with key's item back to memory, unless it holds them. Ones that
// can't be read are written again.
func (s *Service) recall(ctx context.Context, key savedKey) {
	if _, ok := s.saved.get(key); ok {
		return
	}
	var steps, motion string
	var from int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT steps_json, motion_json, context_hash FROM media_suggestions WHERE media_id=? AND account_id=? AND mode=? AND context=?",
			key.media, key.account, string(key.mode), key.context).Scan(&steps, &motion, &from)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	var draft Draft
	if err == nil {
		draft.Steps, err = readSteps(steps)
	}
	if err == nil {
		draft.Motion, err = readSteps(motion)
	}
	if err != nil {
		slog.Warn("Studio could not read an item's saved suggestions", "media", key.media, "error", err)
		return
	}
	s.saved.warm(key, draft, uint64(from))
}

// standing is saved next steps without those that name what the account's Taste never includes, which may have
// been marked since they were written, but for what own names. It reports false where that leaves none.
func (s *Service) standing(ctx context.Context, account int64, draft Draft, own ...string) (Draft, bool, error) {
	never, err := s.neverBut(ctx, account, own...)
	if err != nil {
		return Draft{}, false, err
	}
	had := len(draft.Steps) + len(draft.Motion)
	ruled := func(step suggesting.Step) bool { return taste.Unwanted(step.Words(), never) != "" }
	// Every menu shares the lists held in memory.
	draft.Steps = slices.DeleteFunc(slices.Clone(draft.Steps), ruled)
	draft.Motion = slices.DeleteFunc(slices.Clone(draft.Motion), ruled)
	return draft, had == 0 || len(draft.Steps)+len(draft.Motion) > 0, nil
}

// keep saves next steps in memory and with their item, unless newer ones are on their way or the item
// was deleted meanwhile. Written ones are still shown when they can't be saved.
func (s *Service) keep(ctx context.Context, key savedKey, draft Draft, gen, from uint64) {
	if !s.saved.put(key, draft, gen, from) {
		return
	}
	ctx = context.WithoutCancel(ctx)
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A newer set may have been put, and even saved, since.
		if !s.saved.holds(key, gen) {
			return nil
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO media_suggestions(media_id,account_id,mode,context,steps_json,motion_json,context_hash,updated_at)
			SELECT id,account_id,?3,?4,?5,?6,?7,?8 FROM media WHERE id=?1 AND account_id=?2
			ON CONFLICT(media_id,account_id,mode,context) DO UPDATE SET steps_json=excluded.steps_json, motion_json=excluded.motion_json,
				context_hash=excluded.context_hash, updated_at=excluded.updated_at`,
			key.media, key.account, string(key.mode), key.context, storeSteps(draft.Steps), storeSteps(draft.Motion), int64(from), time.Now().UnixMilli())
		return err
	}); err != nil {
		slog.Warn("Studio could not save an item's suggestions", "media", key.media, "error", err)
	}
}

// savedSteps holds each account's latest next steps per item, mode and context in memory for a day,
// in front of media_suggestions, which keeps them for as long as the item (recall, keep). It also
// tracks which are being written along with a monotonic generation so stale background writes
// cannot overwrite newer refreshes.
type savedSteps struct {
	mu      sync.Mutex
	seq     uint64
	items   map[savedKey]saved
	writing map[savedKey]uint64
	latest  map[savedKey]uint64
	// wanted are keys a menu asked for while a write was under way.
	wanted map[savedKey]bool
}

type savedKey struct {
	account, media int64
	mode           rewriting.Action
	context        string
}

type saved struct {
	draft Draft
	// from is what the item's context was when they were written (steadyContext).
	from  uint64
	until time.Time
	// gen is the write that made them, 0 when they were read back from their item.
	gen uint64
}

// maxSavedSteps bounds each account's saved next steps, so one busy account can't evict another's.
const maxSavedSteps = 200

func (c *savedSteps) get(key savedKey) (Draft, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.items[key]
	return entry.draft, ok && time.Now().Before(entry.until)
}

// current is get, for next steps written from the item's context as it now stands.
func (c *savedSteps) current(key savedKey, from func() uint64) (Draft, bool) {
	draft, ok := c.get(key)
	if !ok {
		return draft, false
	}
	c.mu.Lock()
	was := c.items[key].from
	c.mu.Unlock()
	return draft, was == from()
}

// recentIdeas is how many motion ideas the account's menus lately held a new set keeps clear of.
const recentIdeas = 60

// ideas are the motion ideas the account's menus lately held: those of key's item first, then the
// newest.
func (c *savedSteps) ideas(key savedKey) []suggesting.Step {
	c.mu.Lock()
	defer c.mu.Unlock()
	var keys []savedKey
	for k, entry := range c.items {
		if k.account == key.account && len(entry.draft.Motion) > 0 {
			keys = append(keys, k)
		}
	}
	slices.SortFunc(keys, func(a, b savedKey) int {
		if (a.media == key.media) != (b.media == key.media) {
			if a.media == key.media {
				return -1
			}
			return 1
		}
		return c.items[b].until.Compare(c.items[a].until)
	})
	var out []suggesting.Step
	for _, k := range keys {
		out = append(out, c.items[k].draft.Motion...)
	}
	return out[:min(recentIdeas, len(out))]
}

// restart marks key's next steps as being written afresh, overtaking any write under way, whose
// outcome no longer counts, and returns the new write's generation. Menus waiting on the old write
// wait for the new one.
func (c *savedSteps) restart(key savedKey) uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writing[key] != 0 {
		c.await(key)
	}
	return c.begin(key)
}

// begin marks key as being written under a new generation. Its caller holds mu.
func (c *savedSteps) begin(key savedKey) uint64 {
	if c.writing == nil {
		c.writing = map[savedKey]uint64{}
	}
	if c.latest == nil {
		c.latest = map[savedKey]uint64{}
	}
	c.seq++
	c.writing[key] = c.seq
	c.latest[key] = c.seq
	return c.seq
}

// put holds next steps just written, and reports whether they were, as newer ones may be on their way.
func (c *savedSteps) put(key savedKey, draft Draft, gen, from uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.latest != nil && gen < c.latest[key] {
		return false
	}
	c.hold(key, saved{draft: draft, from: from, gen: gen})
	return true
}

// warm holds next steps read back from their item, unless a write put newer ones meanwhile.
func (c *savedSteps) warm(key savedKey, draft Draft, from uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if entry, ok := c.items[key]; !ok || !time.Now().Before(entry.until) {
		c.hold(key, saved{draft: draft, from: from})
	}
}

// holds reports whether gen's write is still the last put for key.
func (c *savedSteps) holds(key savedKey, gen uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.items[key]
	return !ok || entry.gen == gen
}

// hold makes room for key's next steps and holds them for a day. Its caller holds mu.
func (c *savedSteps) hold(key savedKey, entry saved) {
	if c.items == nil {
		c.items = map[savedKey]saved{}
	}
	now := time.Now()
	maps.DeleteFunc(c.items, func(_ savedKey, entry saved) bool { return now.After(entry.until) })
	for {
		var oldestKey savedKey
		var oldestTime time.Time
		count := 0
		for k, v := range c.items {
			if k.account != key.account {
				continue
			}
			if count++; oldestTime.IsZero() || v.until.Before(oldestTime) {
				oldestKey, oldestTime = k, v.until
			}
		}
		if count < maxSavedSteps {
			break
		}
		delete(c.items, oldestKey)
	}
	entry.until = now.Add(24 * time.Hour)
	c.items[key] = entry
	// A generation matters only while a write for its key may still land.
	maps.DeleteFunc(c.latest, func(k savedKey, _ uint64) bool {
		_, kept := c.items[k]
		return !kept && c.writing[k] == 0
	})
}

// start reports whether key's next steps were not being written, marks them so, and returns a
// generation number for stale-write detection.
func (c *savedSteps) start(key savedKey) (uint64, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writing[key] != 0 {
		return 0, false
	}
	return c.begin(key), true
}

// want marks key as asked for by a menu while it is being written.
func (c *savedSteps) want(key savedKey) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.await(key)
}

// await is want for a caller that holds mu.
func (c *savedSteps) await(key savedKey) {
	if c.wanted == nil {
		c.wanted = map[savedKey]bool{}
	}
	c.wanted[key] = true
}

// finish clears key's in-flight mark and reports whether gen is still the latest write for key,
// and whether a menu asked for it meanwhile, which an overtaken write leaves for the newer one.
func (c *savedSteps) finish(key savedKey, gen uint64) (latest, wanted bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.writing[key] == gen {
		delete(c.writing, key)
		wanted = c.wanted[key]
		delete(c.wanted, key)
	}
	return c.latest == nil || gen >= c.latest[key], wanted
}
