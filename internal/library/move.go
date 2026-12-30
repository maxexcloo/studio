package library

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// moveFile takes a model file to another models folder, on another disk: studio-agent copies and
// checks it, Radiance's fleet file follows, and only then does the old file go. Activity follows it.
func (l library) moveFile(ctx context.Context, a accounts.Account, in agent.Move) (agent.Download, error) {
	if err := l.MayManageFiles(a); err != nil {
		return agent.Download{}, err
	}
	d, err := l.Agent.Move(ctx, in)
	if err != nil {
		return agent.Download{}, plugin.DownloadError(err)
	}
	l.goTask(func() { l.follow(d.ID) })
	return d, nil
}

// reloadWaits are the waits before asking again a Radiance too busy to reload, as it is while a
// model loads: a copy that took minutes is worth more than one try.
var reloadWaits = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, time.Minute, 2 * time.Minute}

// onceFree tries again while Radiance is too busy, for as long as reloadWaits gives it.
func (l library) onceFree(try func() error) error {
	err := try()
	for _, wait := range reloadWaits {
		if !busy(err) || !l.pause(wait) {
			break
		}
		err = try()
	}
	return err
}

// settleMove has Radiance use a moved model's copy, then has studio-agent remove the old file, or
// the copy where Radiance refuses it. A Studio that stops partway settles it when it next starts.
func (l library) settleMove(d agent.Download) {
	ctx := l.Context
	err := l.onceFree(func() error { return l.repointMove(ctx, d.ID) })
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
		_, err := l.Agent.FinishMove(ctx, d.ID, reason)
		if err == nil {
			return
		}
		slog.Warn("Studio could not finish moving a model file", "file", d.Name, "error", err)
		if _, refused := errors.AsType[*agent.Error](err); refused || !l.pause(wait) {
			return
		}
	}
}

func (l library) repointMove(ctx context.Context, id string) error {
	f, err := l.Agent.Fleet(ctx)
	if err != nil {
		return err
	}
	_, _, err = l.applyFleet(ctx,
		func(ctx context.Context) (string, error) { return l.Agent.PreviewMove(ctx, f.Version, id) },
		func(ctx context.Context) (agent.Fleet, error) { return l.Agent.RepointMove(ctx, f.Version, id) })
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
