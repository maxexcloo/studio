package worker

import (
	"cmp"
	"context"

	"github.com/maxexcloo/studio/internal/store"
)

// JobFinished wakes Dream when a job ends: Dream's own for that account, or any non-Dream job,
// which other accounts waiting on the idle delay or Radiance may be waiting on.
func (s *Service) JobFinished(account int64, value any) {
	if job, ok := value.(store.Job); ok {
		if job.Staged && job.Status == "done" {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil {
				s.GoTask(func() { s.review.DiscardWithdrawn(ctx, account) })
			}
		}
		// A job Radiance just finished has left its model open.
		if job.Status == "done" && cmp.Or(job.Provider, store.ProviderRadiance) == store.ProviderRadiance {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil && s.Radiance != nil {
				s.GoTask(func() { s.judgeLoRAs(ctx, job.Model) })
			}
		}
		s.Signal(account)
		if job.Origin != "dream" {
			s.SignalWaiting()
		}
	}
}

// judgeLoRAs asks Radiance which of a model's LoRAs it applies. Radiance says so only of an open
// model, and Dream mostly writes while its models are closed, so it asks here and the kept answers
// serve LoRACatalogue and the comparisons' planner later. A LoRA it can't judge now ends the pass.
func (s *Service) judgeLoRAs(ctx context.Context, model string) {
	if _, busy := s.judging.LoadOrStore(model, struct{}{}); busy {
		return
	}
	defer s.judging.Delete(model)
	listed, err := s.Radiance.LoRANames(ctx, model)
	if err != nil {
		return
	}
	for _, name := range listed {
		if _, known := s.Radiance.LoRAFits(ctx, model, name); !known {
			return
		}
	}
	// A stack is asked about as MakeJobs fits it: each LoRA beside those before it.
	if stack, wanted := s.unjudged.LoadAndDelete(model); wanted {
		names := stack.([]string)
		for i := range names {
			if _, known := s.Radiance.LoRAFits(ctx, model, names[:i+1]...); !known {
				return
			}
		}
	}
}
