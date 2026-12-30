package fleet

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/radiance"
)

// reloadWaits are the waits before asking again a Radiance too busy to reload, as it is while a
// model loads: a copy that took minutes is worth more than one try.
var reloadWaits = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, time.Minute, 2 * time.Minute}

// OnceFree tries again while Radiance is too busy, for as long as reloadWaits gives it.
func (s *Service) OnceFree(try func() error) error {
	err := try()
	for _, wait := range reloadWaits {
		if !busy(err) || !s.Pause(wait) {
			break
		}
		err = try()
	}
	return err
}

// busy reports whether err may pass by itself: the fleet file changed meanwhile, or Radiance is
// loading a model, restarting or away. Radiance refuses a busy reload with 400, as it does a bad
// file, so only its words tell them apart.
func busy(err error) bool {
	if refusal, ok := errors.AsType[*agent.Error](err); ok {
		return refusal.Status == http.StatusPreconditionFailed
	}
	if refusal, ok := errors.AsType[*radiance.HTTPError](err); ok {
		return refusal.Status >= 500 || strings.Contains(refusal.Message, "is busy")
	}
	return err != nil
}
