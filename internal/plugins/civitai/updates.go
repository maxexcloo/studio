package civitai

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// checkDaily looks for newer versions of the Library's Civitai LoRAs ten minutes after Studio
// starts and daily after that.
func (s *service) checkDaily(ctx context.Context) {
	timer := time.NewTimer(10 * time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		s.checkUpdates(ctx)
		timer.Reset(24 * time.Hour)
	}
}

// checkNow starts an update check for an administrator; the event says when it is done.
func (s *service) checkNow(_ context.Context, a store.Account, _ plugin.None) (plugin.None, error) {
	if a.Role != store.Administrator {
		return plugin.None{}, plugin.Refuse(403, "Administrator access required")
	}
	s.goTask(func() { s.checkUpdates(s.Context) })
	return plugin.None{}, nil
}

func (s *service) checkUpdates(ctx context.Context) {
	if !s.checking.CompareAndSwap(false, true) {
		return
	}
	defer s.checking.Store(false)
	ctx = context.WithValue(ctx, background{}, true)
	err := s.recordUpdates(ctx)
	if err != nil {
		slog.Warn("Studio could not check Civitai for LoRA updates", "error", err)
	}
	if !errors.Is(err, errBusy) && ctx.Err() == nil {
		if err := s.matchFiles(ctx); err != nil {
			slog.Warn("Studio could not look its LoRAs up on Civitai", "error", err)
		}
	}
	if recipients, err := s.Store.AccessRecipients(ctx, 0, "*"); err == nil {
		for _, account := range recipients {
			updatesChecked.Publish(s.Publish, account, struct{}{})
		}
	}
}

// recordUpdates keeps, for each Civitai LoRA record, the newest version of its model on the
// installed version's base model that anyone can download: one in early access isn't an update yet.
func (s *service) recordUpdates(ctx context.Context) error {
	loras, err := library.CivitaiLoras(ctx, s.Store)
	if err != nil {
		return err
	}
	models := map[int64]*model{}
	for _, lora := range loras {
		m, seen := models[lora.ModelID]
		if !seen {
			m = &model{}
			if err := s.get(ctx, "/models/"+strconv.FormatInt(lora.ModelID, 10), m); err != nil {
				if errors.Is(err, errBusy) || ctx.Err() != nil {
					return err
				}
				slog.Warn("Studio could not check a Civitai LoRA for updates", "model", lora.ModelID, "error", err)
				m = nil
			}
			models[lora.ModelID] = m
		}
		if m == nil {
			continue
		}
		base := ""
		for _, v := range m.Versions {
			if v.ID == lora.VersionID {
				base = v.BaseModel
			}
		}
		for _, v := range m.Versions {
			if weights(v) != nil && !early(v) && (base == "" || v.BaseModel == base) {
				latest := library.LatestVersion{VersionID: v.ID, Name: v.Name, CheckedAt: time.Now().UnixMilli()}
				if err := library.RecordLatest(ctx, s.Store, lora.ID, latest); err != nil {
					return err
				}
				break
			}
		}
	}
	return nil
}
