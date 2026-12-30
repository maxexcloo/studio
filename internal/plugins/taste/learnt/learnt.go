// Package learnt is what Studio learns of a person from what they rate and make, themes foremost, and what
// that tells the rest of Studio: the steering its writers take, the likes Dream builds on, and the facts of
// models and LoRAs both are read by.
package learnt

import (
	"context"
	"slices"
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/writer"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Service reads what each account's ratings and creations teach.
type Service struct {
	plugin.Services
	// Embedder is nil without an embedding model, which leaves tidy-ups to compare phrases by their words.
	Embedder
	model  string
	writer *writer.Service
	// wake has the worker look for work now.
	wake func()

	mu      sync.Mutex
	learnt  map[int64]Learnt
	changes int
}

func New(deps plugin.Services, embedder Embedder, writer *writer.Service, wake func()) *Service {
	return &Service{Services: deps, Embedder: embedder, model: deps.Models.Embedding, writer: writer, wake: wake, learnt: map[int64]Learnt{}}
}

// Learnt is what Studio learnt from an account's ratings and creations, less what its preferences
// already say.
type Learnt struct {
	Liked    []trait `json:"liked"`
	Disliked []trait `json:"disliked"`
	Samples  int     `json:"samples"`
	// Creations counts the unrated results the person made that teach too.
	Creations int `json:"creations"`
	// Lost is why the work isn't grouped into themes, or what of that fell back, "" when it all is.
	Lost string `json:"lost,omitempty"`
}

// Explanation is cached per account until Taste's observed events say its inputs changed.
func (s *Service) Explanation(ctx context.Context, account int64) (Learnt, error) {
	s.mu.Lock()
	out, ok := s.learnt[account]
	changes := s.changes
	s.mu.Unlock()
	if ok {
		return out, nil
	}
	samples, p, err := s.samples(ctx, account)
	if err != nil {
		return Learnt{}, err
	}
	liked, disliked, lost, err := s.learned(ctx, account, samples, p, traitLimits)
	if err != nil {
		return Learnt{}, err
	}
	open := func(t trait) bool { return owned(p, t) }
	// A result can be both starred and rated in Dream; it counts once.
	rated, made := map[int64]bool{}, 0
	for _, item := range samples {
		if item.made {
			made++
		} else {
			rated[item.id] = true
		}
	}
	out = Learnt{slices.DeleteFunc(liked, open), slices.DeleteFunc(disliked, open), len(rated), made, lost}
	for _, side := range [][]trait{out.Liked, out.Disliked} {
		for i, t := range side {
			if t.Kind == "models" {
				side[i].ModelName = radiance.NameOfModel(ctx, s.Store.Models, t.Name)
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// A change while this ran may have made it stale.
	if s.changes == changes {
		s.learnt[account] = out
	}
	return out, nil
}

// Stale drops account's cached explanation.
func (s *Service) Stale(account int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.learnt, account)
	s.changes++
}
