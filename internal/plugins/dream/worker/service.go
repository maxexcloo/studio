package worker

import (
	"sync"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	"github.com/maxexcloo/studio/internal/plugins/dream/generate"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/quality"
	"github.com/maxexcloo/studio/internal/plugins/dream/review"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
)

// Service steps the accounts' Dream. It keeps state, so Dream makes only one.
type Service struct {
	*core.Service
	deck     *deck.Service
	generate *generate.Service
	learn    *learn.Service
	projects *projects.Service
	quality  *quality.Service
	review   *review.Service
	writer   *writer.Service
	// judging holds the models whose LoRAs judgeLoRAs is asking Radiance about.
	judging sync.Map
	// unjudged holds, by model, a LoRA stack a comparison wanted that Radiance hasn't confirmed, for
	// judgeLoRAs to ask about once the model is open.
	unjudged sync.Map
	// characterRests holds, by account, when Dream next tries to write a character after failing to.
	characterRests sync.Map
	// unwritten holds, by account, until when its love and saved cards let others go ahead, as the
	// writer couldn't write them.
	unwritten sync.Map
	// settling holds, by account, the lock its cards settle and are said to generate under.
	settling sync.Map
	// phases are the accounts' runs of cards Dream writes before making them (writesRun).
	phasesMu sync.Mutex
	phases   map[int64]writePhase
}

func New(c *core.Service) *Service {
	return &Service{Service: c, deck: deck.New(c), generate: generate.New(c), learn: learn.New(c), projects: projects.New(c), quality: quality.New(c), review: review.New(c), writer: writer.New(c)}
}
