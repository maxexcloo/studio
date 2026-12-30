package files

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Move takes a model file to another models folder, on another disk: studio-agent copies and
// checks it, Radiance's fleet file follows, and only then does the old file go. Activity follows it.
func (s *Service) Move(ctx context.Context, a accounts.Account, in agent.Move) (agent.Download, error) {
	if err := s.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	d, err := s.Agent.Move(ctx, in)
	if err != nil {
		return agent.Download{}, plugin.DownloadError(err)
	}
	s.GoTask(func() { s.follow(d.ID) })
	return d, nil
}

// settleMove has Radiance use a moved model's copy, then has studio-agent remove the old file, or
// the copy where Radiance refuses it. A Studio that stops partway settles it when it next starts.
func (s *Service) settleMove(d agent.Download) {
	ctx := s.Context
	err := s.fleet.OnceFree(func() error { return s.repointMove(ctx, d.ID) })
	if ctx.Err() != nil {
		return
	}
	reason := ""
	if err != nil {
		slog.Warn("Radiance did not take a moved model file", "file", d.Name, "to", d.ModelDir, "error", err)
		reason = "Radiance didn't take the file's new place"
	}
	// Until studio-agent hears, the move keeps one of its slots, so only its answer ends the asking.
	for wait := followWait; ; wait = min(2*wait, followMost) {
		_, err := s.Agent.FinishMove(ctx, d.ID, reason)
		if err == nil {
			return
		}
		slog.Warn("Studio could not finish moving a model file", "file", d.Name, "error", err)
		if _, refused := errors.AsType[*agent.Error](err); refused || !s.Pause(wait) {
			return
		}
	}
}

func (s *Service) repointMove(ctx context.Context, id string) error {
	f, err := s.Agent.Fleet(ctx)
	if err != nil {
		return err
	}
	_, _, err = s.fleet.Apply(ctx,
		func(ctx context.Context) (string, error) { return s.Agent.PreviewMove(ctx, f.Version, id) },
		func(ctx context.Context) (agent.Fleet, error) { return s.Agent.RepointMove(ctx, f.Version, id) })
	return err
}
