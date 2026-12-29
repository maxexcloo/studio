package worker

import (
	"time"
)

// writePhaseLimit bounds how long Dream writes a run of cards before making what it wrote, so a
// slow or failing writer never holds it.
const writePhaseLimit = 10 * time.Minute

// writePhase is an account's run of cards of a kind Dream writes before making any.
type writePhase struct {
	kind  string
	since time.Time
	done  bool
}

// writesRun reports whether Dream writes another card of kind before making any, written being
// how many of the kind wait and want how many make a run today. While a Radiance model writes for an account nobody is at, Dream
// writes a whole run first, so the writer and the image or video model aren't swapped for every
// card; a run ends once written, after writePhaseLimit or when the writer fails (endPhase), and
// the next starts once its cards are made.
func (s *Service) writesRun(account int64, kind string, written, want int, now time.Time) bool {
	s.phasesMu.Lock()
	defer s.phasesMu.Unlock()
	if s.phases == nil {
		s.phases = map[int64]writePhase{}
	}
	p, ok := s.phases[account]
	if !ok || p.kind != kind || p.done && written == 0 {
		p = writePhase{kind: kind, since: now}
	}
	p.done = p.done || written >= want || now.Sub(p.since) >= writePhaseLimit
	s.phases[account] = p
	return !p.done
}

// endPhase ends an account's write phase, so Dream makes what it wrote.
func (s *Service) endPhase(account int64) {
	s.phasesMu.Lock()
	defer s.phasesMu.Unlock()
	if p, ok := s.phases[account]; ok {
		p.done = true
		s.phases[account] = p
	}
}
