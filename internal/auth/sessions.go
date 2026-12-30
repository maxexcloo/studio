package auth

import (
	"context"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A page asks for many things at once, each checking the same session, so one read serves them for
// sessionsKept, or until Studio writes anything that could have changed it (database.Writes). The time
// only bounds what another process writes.
const (
	sessionsKept = 5 * time.Second
	sessionsMost = 1024
)

type sessions struct {
	mu   sync.Mutex
	kept map[string]keptSession
}

type keptSession struct {
	account accounts.Account
	used    time.Time
	writes  int64
	until   time.Time
}

// read is the session whose token hashes to key, as db holds it now or did a moment ago.
func (s *sessions) read(ctx context.Context, db *store.Store, key string) (accounts.Account, time.Time, error) {
	// Counted before the read, so a change made during it isn't missed.
	writes, now := db.Writes(), time.Now()
	s.mu.Lock()
	kept, ok := s.kept[key]
	s.mu.Unlock()
	if !ok || kept.writes != writes || now.After(kept.until) {
		account, used, err := db.Accounts.Session(ctx, key)
		if err != nil {
			s.forget(key)
			return account, used, err
		}
		kept = keptSession{account: account, used: used, writes: writes, until: now.Add(sessionsKept)}
		s.mu.Lock()
		if s.kept == nil || len(s.kept) >= sessionsMost {
			s.kept = map[string]keptSession{}
		}
		s.kept[key] = kept
		s.mu.Unlock()
	}
	// Each request has an account of its own to narrow.
	account := kept.account
	account.Access.Features = maps.Clone(account.Access.Features)
	account.Access.Models, account.Access.Off = slices.Clone(account.Access.Models), slices.Clone(account.Access.Off)
	return account, kept.used, nil
}

func (s *sessions) forget(key string) {
	s.mu.Lock()
	delete(s.kept, key)
	s.mu.Unlock()
}
