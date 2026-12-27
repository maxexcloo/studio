package gallery

import (
	"cmp"
	"container/heap"
	"container/list"
	"context"
	"errors"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// ErrOff means the gallery has no model for the request.
var ErrOff = errors.New("Gallery model is not configured")

// Strictness keeps the closest few, few dozen or few hundred: a count holds across embedding
// models, where a likeness threshold would not.
var Strictness = map[string]int{"close": 12, "similar": 48, "loose": 240}

// MaxSimilar is how many items Similar may be asked about together, as a moodboard's are.
const MaxSimilar = 10

// vectorCache keeps the vectors of the most recently searched accounts in memory.
type vectorCache struct {
	mu       sync.Mutex
	limit    int
	use      *list.List
	accounts map[int64]*list.Element
	loading  map[int64]chan struct{}
	gen      map[int64]uint64
}

type accountVectors struct {
	account int64
	ids     []int64
	vectors [][]float32
}

func newVectorCache(limit int) *vectorCache {
	return &vectorCache{limit: limit, use: list.New(), accounts: map[int64]*list.Element{}, loading: map[int64]chan struct{}{}, gen: map[int64]uint64{}}
}

// get returns a snapshot of an account's vectors, loading them on first use without holding mu
// across SQLite reads. Concurrent requests for the same account singleflight.
func (c *vectorCache) get(ctx context.Context, db *store.Store, account int64) ([]int64, [][]float32, error) {
	for {
		c.mu.Lock()
		if e, ok := c.accounts[account]; ok {
			c.use.MoveToFront(e)
			v := e.Value.(*accountVectors)
			ids, vectors := v.ids, v.vectors
			c.mu.Unlock()
			return ids, vectors, nil
		}
		if wait, ok := c.loading[account]; ok {
			c.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			}
		}
		done := make(chan struct{})
		c.loading[account] = done
		gen := c.gen[account]
		c.mu.Unlock()

		ids, vectors, err := db.Vectors(ctx, account)

		c.mu.Lock()
		delete(c.loading, account)
		if err == nil && c.gen[account] == gen {
			c.accounts[account] = c.use.PushFront(&accountVectors{account, ids, vectors})
			if c.use.Len() > c.limit {
				oldest := c.use.Back()
				c.use.Remove(oldest)
				delete(c.accounts, oldest.Value.(*accountVectors).account)
			}
		}
		close(done)
		c.mu.Unlock()
		return ids, vectors, err
	}
}

// add appends or replaces a vector in a loaded account without mutating existing snapshots.
func (c *vectorCache) add(account, id int64, vector []float32) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen[account]++
	if e, ok := c.accounts[account]; ok {
		v := e.Value.(*accountVectors)
		if i := slices.Index(v.ids, id); i >= 0 {
			vectors := slices.Clone(v.vectors)
			vectors[i] = vector
			v.vectors = vectors
			return
		}
		v.ids, v.vectors = append(v.ids, id), append(v.vectors, vector)
	}
}

// remove drops deleted items from a loaded account without mutating existing snapshots.
func (c *vectorCache) remove(account int64, ids ...int64) {
	if len(ids) == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen[account]++
	e, ok := c.accounts[account]
	if !ok {
		return
	}
	drop := make(map[int64]bool, len(ids))
	for _, id := range ids {
		drop[id] = true
	}
	v := e.Value.(*accountVectors)
	keptIDs := make([]int64, 0, len(v.ids))
	keptVectors := make([][]float32, 0, len(v.vectors))
	for i, id := range v.ids {
		if !drop[id] {
			keptIDs = append(keptIDs, id)
			keptVectors = append(keptVectors, v.vectors[i])
		}
	}
	if len(keptIDs) != len(v.ids) {
		v.ids, v.vectors = keptIDs, keptVectors
	}
}

type scored struct {
	id    int64
	score float32
}

// closest is a min-heap of the best scores so far.
type closest []scored

func (h closest) Len() int           { return len(h) }
func (h closest) Less(i, j int) bool { return h[i].score < h[j].score }
func (h closest) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *closest) Push(x any)        { *h = append(*h, x.(scored)) }
func (h *closest) Pop() any {
	old := *h
	x := old[len(old)-1]
	*h = old[:len(old)-1]
	return x
}

// FindsSimilar reports whether the gallery has an embedding model to find similar items with.
func (s *Service) FindsSimilar() bool { return s != nil && s.embedding != "" }

// Similar ranks an account's visible items by how alike they look to those given taken together,
// closest first. Pending means none of those has a vector yet.
func (s *Service) Similar(ctx context.Context, account int64, to []int64, strictness string) ([]int64, bool, error) {
	if !s.FindsSimilar() {
		return nil, false, ErrOff
	}
	ids, vectors, err := s.vectors.get(ctx, s.db, account)
	if err != nil {
		return nil, false, err
	}
	var base []float32
	for i, id := range ids {
		if !slices.Contains(to, id) || base != nil && len(vectors[i]) != len(base) {
			continue
		}
		if base == nil {
			base = make([]float32, len(vectors[i]))
		}
		for j, v := range vectors[i] {
			base[j] += v
		}
	}
	if base == nil {
		return nil, true, nil
	}
	visible, err := s.db.VisibleIDs(ctx, account)
	if err != nil {
		return nil, false, err
	}
	for _, id := range to {
		delete(visible, id)
	}
	return rank(base, ids, vectors, visible, Strictness[strictness], nil), false, nil
}

func dot(a, b []float32) float32 {
	var sum float32
	for i, v := range a {
		sum += v * b[i]
	}
	return sum
}

// rank lists up to limit of the items to keep by how alike their vectors are to base, closest first,
// leaving out those fits turns down.
func rank(base []float32, ids []int64, vectors [][]float32, keep map[int64]bool, limit int, fits func(score float32) bool) []int64 {
	best := make(closest, 0, limit+1)
	for i, vector := range vectors {
		if len(vector) != len(base) || !keep[ids[i]] {
			continue
		}
		score := dot(vector, base)
		if fits != nil && !fits(score) {
			continue
		}
		if len(best) < limit {
			heap.Push(&best, scored{ids[i], score})
		} else if score > best[0].score {
			best[0] = scored{ids[i], score}
			heap.Fix(&best, 0)
		}
	}
	slices.SortFunc(best, func(a, b scored) int { return cmp.Or(cmp.Compare(b.score, a.score), cmp.Compare(a.id, b.id)) })
	out := make([]int64, len(best))
	for i, item := range best {
		out[i] = item.id
	}
	return out
}

// Status is what Upkeep has left and how each of its tasks stands.
func (s *Service) Status(ctx context.Context) (Status, error) {
	counts, err := s.db.DescriptionStatus(ctx, s.Version)
	if err != nil {
		return Status{}, err
	}
	status := Status{Captions: s.vision != "", Vectors: s.embedding != "", Refusal: s.background.CloudRefusal(), DescriptionStatus: counts}
	if next := s.background.NextOpen(); !next.IsZero() {
		status.NextRun = next.Format(time.RFC3339)
	}
	if status.Tasks, err = s.tasks(ctx, counts); err != nil {
		return Status{}, err
	}
	return status, nil
}

// tasks is how each part of Upkeep that is on stands.
func (s *Service) tasks(ctx context.Context, counts store.DescriptionStatus) ([]Task, error) {
	ran, err := s.db.LastSampled(ctx, "caption", "embed", "quality", "dream-review", "gallery-title", "dream-proposal")
	if err != nil {
		return nil, err
	}
	away, err := s.db.Away(ctx)
	if err != nil {
		return nil, err
	}
	out := []Task{}
	add := func(id string, waiting int, last time.Time) *Task {
		task := Task{ID: id, Waiting: waiting}
		if !last.IsZero() {
			task.LastRun = last.Format(time.RFC3339)
		}
		out = append(out, task)
		return &out[len(out)-1]
	}
	scheduled := func(id radiance.Task, model string, waiting int, last time.Time) {
		task, state := add(string(id), waiting, last), s.background.State(id, model)
		if !state.Next.IsZero() {
			task.NextRun = state.Next.Format(time.RFC3339)
		}
		switch {
		case state.Running:
			task.State = "running"
		case waiting == 0:
			task.State = "done"
		case state.Stuck:
			task.State = "unavailable"
		case !state.Next.IsZero():
			task.State = "hours"
		case !away:
			task.State = "people"
		case state.Asking:
			task.State = "dream"
		default:
			task.State = "turn"
		}
	}
	if s.vision != "" {
		scheduled(radiance.Captions, s.vision, counts.Captions, ran["caption"])
	}
	if s.Unreviewed != nil {
		waiting, err := s.Unreviewed(ctx)
		if err != nil {
			return nil, err
		}
		last := ran["quality"]
		if ran["dream-review"].After(last) {
			last = ran["dream-review"]
		}
		scheduled(radiance.DreamReviews, s.reviewer, waiting, last)
	}
	if s.embedding != "" {
		scheduled(radiance.Embeddings, s.embedding, counts.Vectors, ran["embed"])
	}
	if s.titles {
		add("titles", 0, ran["gallery-title"])
	}
	if last := ran["dream-proposal"]; !last.IsZero() {
		add("dream-proposals", 0, last)
	}
	return out, nil
}

type Status struct {
	// Captions and Vectors report whether each model is configured.
	Captions bool `json:"captionsOn"`
	Vectors  bool `json:"vectorsOn"`
	// NextRun is when Upkeep's hours next open, empty while they are open or unset.
	NextRun string `json:"nextRun,omitempty"`
	// Refusal is why the cloud gateway refused the last embeddings, empty once it makes some.
	Refusal string `json:"refusal,omitempty"`
	Tasks   []Task `json:"tasks"`
	store.DescriptionStatus
}

// Task is how one part of Upkeep stands, by its setting's name.
type Task struct {
	ID      string `json:"id"`
	Waiting int    `json:"waiting"`
	// LastRun is when it last did some work, empty after a month without.
	LastRun string `json:"lastRun,omitempty"`
	// NextRun is when its hours next open, empty while they are open or it has none.
	NextRun string `json:"nextRun,omitempty"`
	// State is running, done, or what it waits for: its hours, people's work, dream's current run,
	// its turn, or a model that is unavailable. It is empty for one that runs as results arrive.
	State string `json:"state,omitempty"`
}

var descriptionsProgress = events.Of[Status]("descriptions.progress")

// CatchUp starts a pass over what is left now, before Dream's work, retrying what failed, and answers with what it starts on:
// counted before the pass wakes, which can otherwise finish some of it first.
func (s *Service) CatchUp(ctx context.Context) (Status, error) {
	if err := s.db.RetryDescriptions(ctx); err != nil {
		return Status{}, err
	}
	s.background.CatchUp()
	status, err := s.Status(ctx)
	s.signal()
	return status, err
}
