package queue

import (
	"context"
	"encoding/json"
	"log/slog"
	"slices"

	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// CatalogueProvider is the provider of upscales, which reads the models the account may use.
type CatalogueProvider interface {
	Catalogue(context.Context, accounts.Account) ([]radiance.Model, error)
}

// UpscaleOptions lists what the account can upscale with, by its upscaler's catalogue.
func (q *Queue) UpscaleOptions(ctx context.Context, a accounts.Account) (jobrequest.UpscaleOptions, error) {
	models, err := q.providers["upscale"].(CatalogueProvider).Catalogue(ctx, a)
	if err != nil {
		return jobrequest.UpscaleOptions{}, err
	}
	return jobrequest.UpscaleOptionsFrom(ctx, q.db, a, models)
}

// upscaleAfter queues an upscale of each image a finished job made, the second half of a draft
// then upscale: with the model, size and strength the job chose, else
// the account's first upscaler at 2× and its strength.
func (q *Queue) upscaleAfter(job jobs.Job) {
	if job.Route() != "image" {
		return
	}
	ctx := context.WithoutCancel(q.ctx)
	a, err := q.db.Accounts.EnabledAccount(ctx, job.AccountID)
	if err != nil {
		slog.Error("find the account to upscale for", "job", job.ID, "error", err)
		return
	}
	size, err := jobrequest.AfterSize(job.UpscaleAfter.Size)
	if err != nil {
		slog.Error("upscale after a draft", "job", job.ID, "error", err)
		return
	}
	// A target needs whichever scale reaches it, so any upscaler may do.
	scale := size.Factor()
	if size.Target != 0 {
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	engine, ok := options.Engine(false, scale)
	if i := slices.IndexFunc(options.Engines, func(e jobrequest.UpscaleEngine) bool { return e.ID == job.UpscaleAfter.Model }); i >= 0 {
		engine, ok = options.Engines[i], true
	}
	if err != nil || !ok {
		slog.Warn("upscale after a draft", "job", job.ID, "engines", len(options.Engines), "error", err)
		return
	}
	if engine.Strength {
		size.Strength = options.StrengthOn(engine, job.UpscaleAfter.Strength)
	}
	request, _ := json.Marshal(size)
	for _, id := range job.ResultIDs {
		_, err := q.Admit(ctx, a, jobs.Job{Kind: "upscale", Model: engine.ID, Request: request, ParentID: &id})
		if err != nil {
			slog.Error("upscale after a draft", "job", job.ID, "media", id, "error", err)
		}
	}
}

// UpscaleIdle queues an upscale of item to size, as jobrequest.AfterSize reads it, as Dream's work under ref. It
// reports false for an item already that large, or that no upscaler takes.
func (q *Queue) UpscaleIdle(ctx context.Context, a accounts.Account, item items.Media, size, ref string) (bool, error) {
	request, err := jobrequest.AfterSize(size)
	if err != nil {
		return false, err
	}
	scale := request.Factor()
	if request.Target != 0 {
		if request.Target <= max(item.Width, item.Height) {
			return false, nil
		}
		// A target needs whichever scale reaches it, so any upscaler may do.
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	if err != nil {
		return false, err
	}
	engine, ok := options.Engine(item.Kind == "video", scale)
	if !ok {
		return false, nil
	}
	request.Strength = options.StrengthOn(engine, nil)
	body, _ := json.Marshal(request)
	_, err = q.Admit(ctx, a, jobs.Job{Kind: "upscale", Model: engine.ID, Request: body, ParentID: &item.ID, Origin: provenance.UpgradeOrigin.Kind, OriginRef: ref})
	return err == nil, err
}
