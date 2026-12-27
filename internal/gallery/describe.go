package gallery

import (
	"context"
	"errors"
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
// the embedding model can't read the search without making other work wait.
func (s *Service) Described(ctx context.Context, account int64, filter store.GalleryFilter) (found []int64, pending bool, err error) {
	text := strings.ToLower(strings.Join(strings.Fields(filter.Search), " "))
	if !s.FindsSimilar() || text == "" {
		return nil, false, nil
	}
	ids, vectors, err := s.vectors.get(ctx, s.db, account)
	if err != nil || len(ids) == 0 {
		return nil, false, err
	}
	query, err := s.queries.get(text, func() ([]float32, error) { return s.embedText(ctx, text) })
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

// embedText is a search's unit vector.
func (s *Service) embedText(ctx context.Context, text string) ([]float32, error) {
	var vectors [][]float64
	err := s.background.Now(ctx, s.embedding, func(ctx context.Context) (err error) {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		vectors, err = s.radiance.Embed(ctx, s.embedding, []string{text})
		return err
	})
	if err != nil {
		return nil, err
	}
	return unit(vectors[0]), nil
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
