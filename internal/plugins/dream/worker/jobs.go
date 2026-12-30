package worker

import (
	"cmp"
	"context"
	"log/slog"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// JobFinished settles the cards of Dream's own job as it ends, as the account's step may be writing its
// next idea for as long as the text model takes. It then wakes Dream: for that account, or after any
// non-Dream job also for others, which may be waiting on the idle delay or Radiance. The queue calls it
// holding its own locks, so what needs those or the store runs beside it.
func (s *Service) JobFinished(account int64, value any) {
	if job, ok := value.(jobs.Job); ok {
		if job.Staged && job.Status == "done" {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil {
				s.GoTask(func() { s.review.DiscardWithdrawn(ctx, account) })
			}
		}
		// A job Radiance just finished has left its model open.
		if job.Status == "done" && cmp.Or(job.Provider, provenance.ProviderRadiance) == provenance.ProviderRadiance {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil && s.Radiance != nil {
				s.GoTask(func() { s.judgeLoRAs(ctx, job.Model) })
			}
		}
		if job.Origin == "dream" {
			if ctx := s.Context; ctx != nil && ctx.Err() == nil {
				s.GoTask(func() {
					// The step this wakes tries again.
					if err := s.reconcile(ctx, account); err != nil && ctx.Err() == nil {
						slog.Warn("Dream could not settle a finished job's card", "account", account, "job", job.ID, "error", err)
					}
				})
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
