package motion

import (
	"github.com/maxexcloo/studio/internal/store/models"
)

// Parts are the parts of a clip a template states that it decides, which an idea leaves alone. Silent is
// speech decided by ruling it out. What free words decide is for the model that reads them.
type Parts struct{ Events, Speech, Silent bool }

// With is the parts either decides.
func (p Parts) With(other Parts) Parts {
	return Parts{p.Events || other.Events, p.Speech || other.Speech, p.Silent || other.Silent}
}

// Settle adds what a template or modifier decides to the brief. Applied in turn, a later one's word
// on speech replaces an earlier one's.
func (b *Brief) Settle(parts Parts, talk bool) {
	if parts.Speech {
		b.Talk, b.Decided.Silent = talk, false
	}
	b.Decided = b.Decided.With(parts)
}

// cutSeconds is the length from which a clip may cut.
const cutSeconds = 8

// Cuts reports whether a clip that opens on a picture may cut once to a new angle by itself: only
// where its model holds its people and place across a cut.
func Cuts(p models.Prompting, seconds float64) bool { return p.Cuts && seconds >= cutSeconds }
