package listing

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
)

// shuffled permutes IDs by an affine map modulo a prime above 2^32, its multiplier and offset
// drawn from the seed, so each seed gives a different order.
const shuffled = "((id * ? + ?) % 4294967311)"

func shuffle(seed string) (int64, int64) {
	sum := sha256.Sum256([]byte(seed))
	return 1 + int64(binary.BigEndian.Uint32(sum[:4]))%4294967310, int64(binary.BigEndian.Uint32(sum[4:8]))
}

// shuffleOrder takes one member of each set at a time, then alternates lanes of origin, model
// and 90-day age. Ordering the whole filtered gallery costs a window pass, so each seed's order
// is kept (a few recent ones per Store) and pages slice it: a page reflects the gallery as it was
// when the seed was first read, so new items wait for a new seed and removed ones leave the order
// as a page finds them gone.
func (s *Store) shuffleOrder(ctx context.Context, account int64, filter GalleryFilter, clause string, args []any) ([]int64, error) {
	key := shuffleKey(account, filter)
	if order, ok := s.shuffles.get(key); ok {
		return order, nil
	}
	a, b := shuffle(filter.Seed)
	order, err := s.mediaIDs(ctx, `WITH picked AS (
			SELECT id, set_id, origin, model, created_at, `+shuffled+` AS shuffle FROM media WHERE `+clause+`
		), deep AS (
			SELECT *, row_number() OVER (PARTITION BY coalesce(set_id, -id) ORDER BY shuffle) AS depth FROM picked
		), laned AS (
			SELECT *, row_number() OVER (PARTITION BY depth, origin, model, created_at / 7776000000 ORDER BY shuffle) AS position,
				min(shuffle) OVER (PARTITION BY origin, model, created_at / 7776000000) AS lane FROM deep
		) SELECT id FROM laned ORDER BY depth, position, lane, id`, append([]any{a, b}, args...)...)
	if err != nil {
		return nil, err
	}
	s.shuffles.put(key, order)
	return order, nil
}

// bestOrder is the best sort's order. With a seed it is kept as a shuffle's is, so rating an item
// doesn't move the rest.
func (s *Store) bestOrder(ctx context.Context, account int64, filter GalleryFilter, clause string, args []any) ([]int64, error) {
	key := shuffleKey(account, filter)
	if filter.Seed != "" {
		if order, ok := s.shuffles.get(key); ok {
			return order, nil
		}
	}
	order, err := s.mediaIDs(ctx, "SELECT id FROM media WHERE "+clause+" ORDER BY created_at DESC, id DESC", args...)
	if err == nil && s.RankBest != nil {
		order, err = s.RankBest(ctx, account, order)
	}
	if err != nil {
		return nil, err
	}
	if filter.Seed != "" {
		s.shuffles.put(key, order)
	}
	return order, nil
}

func shuffleKey(account int64, filter GalleryFilter) string {
	key, _ := json.Marshal(struct {
		Account        int64
		Filter         GalleryFilter
		FamilyModels   []string
		FamilyPrefixes []string
	}{account, filter, filter.FamilyModels, filter.FamilyPrefixes})
	return string(key)
}
