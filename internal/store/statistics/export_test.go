package statistics

import "context"

func (s *Store) PruneSamples(ctx context.Context) { s.pruneSamples(ctx) }
