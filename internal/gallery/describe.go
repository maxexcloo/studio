package gallery

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// maxDescribed is how many items a search finds by meaning.
const maxDescribed = 48

// Described ranks the items a filter keeps, its search aside, by how well they show what the search
// describes, closest first, leaving out those the search's words find and weak matches. Pending means
// the embedding model can't read the search without making other work wait; the account hears
// store.GalleryReadable once it could.
func (s *Service) Described(ctx context.Context, account int64, filter store.GalleryFilter) (found []int64, pending bool, err error) {
	text := strings.ToLower(strings.Join(strings.Fields(filter.Search), " "))
	if !s.FindsSimilar() || text == "" {
		return nil, false, nil
	}
	ids, vectors, err := s.vectors.get(ctx, s.db, account)
	if err != nil || len(ids) == 0 {
		return nil, false, err
	}
	defer func() {
		if pending {
			s.unread.add(account)
		}
	}()
	reads, err := s.readsPictures(ctx, account, ids, vectors)
	if errors.Is(err, radiance.ErrHeld) {
		return nil, true, nil
	}
	if err != nil || !reads {
		return nil, false, err
	}
	query, err := s.queries.get(text, func() ([]float32, error) {
		read, err := s.embedTexts(ctx, []string{text})
		if err != nil {
			return nil, err
		}
		return read[0], nil
	})
	if errors.Is(err, radiance.ErrHeld) {
		return nil, true, nil
	}
	if err != nil {
		return nil, false, err
	}
	worded, err := s.db.GalleryIDs(ctx, account, filter)
	if err != nil {
		return nil, false, err
	}
	filter.Search = ""
	kept, err := s.db.GalleryIDs(ctx, account, filter)
	if err != nil {
		return nil, false, err
	}
	keep := make(map[int64]bool, len(kept))
	for _, id := range kept {
		keep[id] = true
	}
	for _, id := range worded {
		delete(keep, id)
	}
	return rank(query, ids, vectors, keep, maxDescribed, stands(query, vectors)), false, nil
}

// unread holds the accounts whose search by meaning couldn't be read, until one could.
type unread struct {
	mu       sync.Mutex
	accounts map[int64]bool
	wake     chan struct{}
	// rest is the least time between telling them, as Radiance may still turn the next search away.
	rest time.Duration
}

func (u *unread) add(account int64) {
	u.mu.Lock()
	u.accounts[account] = true
	u.mu.Unlock()
	select {
	case u.wake <- struct{}{}:
	default:
	}
}

func (u *unread) take() []int64 {
	u.mu.Lock()
	defer u.mu.Unlock()
	accounts := slices.Collect(maps.Keys(u.accounts))
	clear(u.accounts)
	return accounts
}

// tellReadable tells the accounts whose search by meaning had to wait once one could run, until ctx
// ends. It never loads the model: the search asked again does, on the terms it always has.
func (s *Service) tellReadable(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.unread.wake:
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(s.unread.rest):
		}
		if s.background.Room(ctx, s.embedding) != nil {
			return
		}
		for _, account := range s.unread.take() {
			store.GalleryReadable.Publish(s.hub.Publish, account, struct{}{})
		}
	}
}

// knownItems is how many items' own words test whether the model reads text and pictures alike.
const knownItems = 12

// readsPictures reports whether the embedding model puts text and pictures in one space, as only then
// can a search find by meaning: the captions (or prompts) of most of a spread of an account's items
// must land nearer their own item than nine tenths of the rest. By chance one in ten would. It is
// asked once per account, and taken as no while too few items have words.
func (s *Service) readsPictures(ctx context.Context, account int64, ids []int64, vectors [][]float32) (bool, error) {
	if reads, ok := s.reads.Load(account); ok {
		return reads.(bool), nil
	}
	at := map[int64]int{}
	var spread []int64
	for i := 0; i < len(ids); i += max(1, len(ids)/(4*knownItems)) {
		at[ids[i]] = i
		spread = append(spread, ids[i])
	}
	items, err := s.db.Gallery(ctx, account, store.GalleryFilter{IDs: spread, Chosen: true}, nil, len(spread))
	if err != nil {
		return false, err
	}
	var texts []string
	var own []int
	for _, item := range items {
		if text := strings.TrimSpace(cmp.Or(item.Caption, item.Prompt)); text != "" && len(texts) < knownItems {
			texts, own = append(texts, radiance.Truncate(text, 300)), append(own, at[item.ID])
		}
	}
	if len(texts) < knownItems {
		return false, nil
	}
	read, err := s.embedTexts(ctx, texts)
	if err != nil {
		return false, err
	}
	right := 0
	for i, text := range read {
		if len(vectors[own[i]]) != len(text) {
			continue
		}
		mine, nearer := dot(vectors[own[i]], text), 0
		for _, vector := range vectors {
			if len(vector) == len(text) && dot(vector, text) > mine {
				nearer++
			}
		}
		if nearer*10 < len(vectors) {
			right++
		}
	}
	reads := right*2 > knownItems
	slog.Info("Search by meaning tested the embedding model", "model", s.embedding, "right", right, "of", knownItems, "works", reads)
	s.reads.Store(account, reads)
	return reads, nil
}

// stands reports whether a score stands out from how alike the account's items are to query. A model
// scores even unrelated pictures well above zero, by an amount that is its own, so no fixed score
// would do. The spread is that of the lower half, which a gallery full of matches doesn't widen, and
// past three of it unrelated pictures were rare in EmbeddingGemma 2's scores.
func stands(query []float32, vectors [][]float32) func(float32) bool {
	scores := make([]float32, 0, len(vectors))
	for _, vector := range vectors {
		if len(vector) == len(query) {
			scores = append(scores, dot(vector, query))
		}
	}
	if len(scores) == 0 {
		return nil
	}
	slices.Sort(scores)
	median := scores[len(scores)/2]
	least := median + 3*(median-scores[len(scores)*16/100])
	return func(score float32) bool { return score > least }
}

// embedTexts are the texts' unit vectors.
func (s *Service) embedTexts(ctx context.Context, texts []string) ([][]float32, error) {
	var vectors [][]float64
	err := s.background.Now(ctx, s.embedding, func(ctx context.Context) (err error) {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		vectors, err = s.radiance.Embed(ctx, s.embedding, texts)
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([][]float32, len(vectors))
	for i, vector := range vectors {
		out[i] = store.Unit(vector)
	}
	return out, nil
}

// queryCache keeps the vectors of the latest searches.
type queryCache struct {
	mu      sync.Mutex
	texts   []string
	vectors map[string][]float32
}

const maxQueries = 256

func (c *queryCache) get(text string, embed func() ([]float32, error)) ([]float32, error) {
	c.mu.Lock()
	vector, ok := c.vectors[text]
	c.mu.Unlock()
	if ok {
		return vector, nil
	}
	vector, err := embed()
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.vectors[text]; !ok {
		if len(c.texts) == maxQueries {
			delete(c.vectors, c.texts[0])
			c.texts = slices.Delete(c.texts, 0, 1)
		}
		c.texts = append(c.texts, text)
		c.vectors[text] = vector
	}
	return vector, nil
}
