package generate

import (
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/quality"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
)

// Service drafts cards and makes their jobs. Dream has one, as it knows which saved cards are being looked at and
// which clips rest.
type Service struct {
	*core.Service
	learn   *learn.Service
	quality *quality.Service
	writer  *writer.Service
	// looking holds the saved cards a vision model is yet to look at.
	looking sync.Map
	// uncontinued holds, by clip, until when Dream leaves it, as what follows it couldn't be written.
	uncontinued sync.Map
}

// rests reports whether a clip is left alone for now (uncontinued).
func (s *Service) rests(clip int64) bool {
	until, _ := s.uncontinued.Load(clip)
	at, resting := until.(time.Time)
	return resting && time.Now().Before(at)
}

func New(c *core.Service) *Service {
	return &Service{Service: c, learn: learn.New(c), quality: quality.New(c), writer: writer.New(c)}
}
