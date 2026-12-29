package queue

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// DraftThreshold is the pixel ceiling for a ~1K draft image (StandardPixels with a 5% rounding margin),
// and remakeFallbackPixels (1.5K) is the native remake target for models whose default is 1K but
// whose card allows larger output.
const (
	DraftThreshold       = StandardPixels * 105 / 100
	remakeFallbackPixels = 1456 * 1456
)

// batchImageCount returns the total number of images admitted together in jobs, excluding a
// comparison whose variants deliberately vary size.
func batchImageCount(jobs []store.Job) int {
	images := 0
	allCompare := true
	sizes := map[string]bool{}
	for _, job := range jobs {
		if job.Route() != "image" {
			continue
		}
		var req struct {
			N    int    `json:"n"`
			Size string `json:"size"`
		}
		_ = json.Unmarshal(job.Request, &req)
		images += max(1, req.N)
		if job.Origin != "compare" {
			allCompare = false
			continue
		}
		if req.Size != "" {
			sizes[req.Size] = true
		}
	}
	if allCompare && len(sizes) > 1 {
		return 0
	}
	return images
}

// applyDraftSize scales a bulk image job down to ~1K, or its model's MinPixels, and marks it a draft
// when the batch meets the account's Images Bulk Draft threshold. One already about 1K is a draft as
// it is; one its model can't make smaller runs at full size and isn't, as there is nothing to upgrade.
// A draft run again stays one. Dream's own work keeps the size Dream chose.
func (q *Queue) applyDraftSize(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage, batchImages int) error {
	if job.Route() != "image" || job.Action == "upscale" {
		return nil
	}
	again := job.Draft
	if !again {
		if job.Background() {
			return nil
		}
		prefs, err := q.db.Preferences(ctx, a.ID)
		if err != nil {
			return err
		}
		minImages := prefs.DraftThreshold()
		var count int
		_ = json.Unmarshal(params["n"], &count)
		if minImages <= 0 || max(batchImages, count) < minImages {
			return nil
		}
		job.Draft = true
	}
	if job.Provider == store.ProviderCloud {
		var res string
		if json.Unmarshal(params["resolution"], &res) == nil && (res == "2k" || res == "4k") {
			params["resolution"], _ = json.Marshal("1k")
		}
		var size string
		if json.Unmarshal(params["size"], &size) == nil {
			if w, h := radiance.Size(size); w > 0 && h > 0 && w*h > DraftThreshold {
				draft := Capabilities{Kind: "image", SizeMultiple: 16}.Fit(float64(w)/float64(h), StandardPixels)
				if dw, dh := radiance.Size(draft); dw > 0 && dh > 0 && dw*dh < w*h {
					params["size"], _ = json.Marshal(draft)
				}
			}
		}
		return nil
	}
	card, _, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return err
	}
	var size string
	_ = json.Unmarshal(params["size"], &size)
	intended := cmp.Or(size, card.Capabilities.ImageDefaultSize)
	w, h := radiance.Size(intended)
	if w <= 0 || h <= 0 || w*h <= DraftThreshold {
		return nil
	}
	c := ModelCapabilities(card)
	draft := c.Draft(float64(w) / float64(h))
	if dw, dh := radiance.Size(draft); dw > 0 && dh > 0 && dw*dh < w*h {
		params["size"], _ = json.Marshal(draft)
		return nil
	}
	// A draft run again comes in at its draft's size, under the model's own in that shape.
	ow, oh := radiance.Size(c.Fit(float64(w)/float64(h), c.Area()))
	job.Draft = again && w*h < ow*oh
	return nil
}

type requestKey struct{}

// request counts the images one request makes, which may take several calls.
type request struct{ made, total atomic.Int64 }

// WithRequest makes the runs queued under ctx one request, such as a chat reply's, so its calls
// count together towards a bulk run.
func WithRequest(ctx context.Context) context.Context {
	return context.WithValue(ctx, requestKey{}, &request{})
}

// WithTotal says how many images the request under ctx makes across all its calls, so the first
// ones draft with the rest.
func WithTotal(ctx context.Context, images int) context.Context {
	r, ok := ctx.Value(requestKey{}).(*request)
	if !ok {
		ctx = WithRequest(ctx)
		r = ctx.Value(requestKey{}).(*request)
	}
	r.total.Store(max(r.total.Load(), int64(images)))
	return ctx
}

// Total is how many images the request under ctx makes in all once it queues some more: those it has
// queued with them, or more where WithTotal said so.
func Total(ctx context.Context, more int) int {
	r, ok := ctx.Value(requestKey{}).(*request)
	if !ok {
		return more
	}
	return int(max(r.made.Load()+int64(more), r.total.Load()))
}

// requestImages adds a batch to the request under ctx and returns how many images the request makes
// so far, or in all where that is known, with an undo for a batch that is refused. A comparison
// counts alone, with those of its jobs held for later (WithBatch), so that its sides stay one size.
func requestImages(ctx context.Context, jobs []store.Job) (int, func()) {
	if whole, ok := ctx.Value(batchKey{}).([]store.Job); ok {
		jobs = whole
	}
	batch := batchImageCount(jobs)
	r, ok := ctx.Value(requestKey{}).(*request)
	if !ok || batch == 0 || slices.ContainsFunc(jobs, func(j store.Job) bool { return j.Origin == "compare" }) {
		return batch, func() {}
	}
	made := r.made.Add(int64(batch))
	return int(max(made, r.total.Load())), func() { r.made.Add(-int64(batch)) }
}

// Rate records an item's verdict, or undoes its last with a nil one. It also answers the verdict the
// item had.
func (q *Queue) Rate(ctx context.Context, a store.Account, id int64, verdict *string) (store.Media, string, error) {
	item, was, err := q.db.Rate(ctx, a.ID, id, verdict)
	if err == nil {
		store.MediaVerdict.Publish(q.hub.Publish, a.ID, item)
	}
	return item, was, err
}

// RateAll is Rate for several items in one write.
func (q *Queue) RateAll(ctx context.Context, a store.Account, ids []int64, verdict string) ([]store.Rated, error) {
	results, err := q.db.RateAll(ctx, a.ID, ids, verdict)
	if err != nil {
		return nil, err
	}
	for _, r := range results {
		if r.Err == nil {
			store.MediaVerdict.Publish(q.hub.Publish, a.ID, r.Item)
		}
	}
	return results, nil
}

// upgradesSince is how far back a liked draft is still upgraded, and upgradeAgain how long one that
// couldn't be started waits to be looked at again.
const (
	upgradesSince = 7 * 24 * time.Hour
	upgradeAgain  = time.Hour
)

// SetUpgradeHold registers what keeps an account's upgrades of liked drafts waiting: Dream's hours,
// where Dream runs for it.
func (q *Queue) SetUpgradeHold(hold func(context.Context, store.Account) bool) { q.upgradeHold = hold }

// RunUpgrades upgrades liked drafts until ctx ends, looking every minute. Idle is how long nobody
// must have been here where Dream doesn't say.
func (q *Queue) RunUpgrades(ctx context.Context, idle time.Duration) {
	for wait(ctx, time.Minute) == nil {
		if err := q.UpgradeLiked(ctx, cmp.Or(q.quiet, idle)); err != nil && ctx.Err() == nil {
			slog.Error("upgrade liked drafts", "error", err)
		}
	}
}

// UpgradeLiked starts one upgrade for each account that chose one (upscale or native remake) with liked
// bulk drafts still owed it, as Dream's work, once nobody has been here or liked one for idle. A
// waiting upgrade whose draft is no longer liked is cancelled. Only one call may run at a time.
func (q *Queue) UpgradeLiked(ctx context.Context, idle time.Duration) error {
	unwanted, err := q.db.UnwantedUpgrades(ctx)
	if err != nil {
		return err
	}
	for _, job := range unwanted {
		if _, err := q.cancelEach(ctx, job.AccountID, []store.Job{job}, true); err != nil {
			return err
		}
	}
	if !q.Unattended(ctx) {
		return nil
	}
	now := time.Now()
	quiet := now.Add(-idle).UnixMilli()
	if here, err := q.lastHere(ctx); err != nil || here > quiet {
		return err
	}
	owed, err := q.db.OwedUpgrades(ctx, now.Add(-upgradesSince), DraftThreshold)
	if err != nil {
		return err
	}
	maps.DeleteFunc(q.upgradeTried, func(_ int64, at time.Time) bool { return now.Sub(at) >= upgradeAgain })
	accounts := map[int64][]store.OwedUpgrade{}
	for _, draft := range owed {
		accounts[draft.Account] = append(accounts[draft.Account], draft)
	}
	for id, drafts := range accounts {
		// Someone still liking drafts is still going through the run.
		if drafts[len(drafts)-1].LikedAt > quiet {
			continue
		}
		a, err := q.db.EnabledAccount(ctx, id)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		prefs, err := q.db.Preferences(ctx, id)
		if err != nil {
			return err
		}
		if prefs.DraftUpgrade() == store.DraftModeOff {
			continue
		}
		if q.upgradeHold != nil && q.upgradeHold(ctx, a) {
			continue
		}
		for _, draft := range drafts {
			if _, tried := q.upgradeTried[draft.Media]; tried {
				continue
			}
			started, err := q.upgrade(ctx, a, prefs, draft.Media)
			if started {
				break
			}
			if errors.Is(err, ErrUpscaleUnavailable) {
				slog.Warn("upgrade a liked bulk draft", "media", draft.Media, "error", err)
				break
			}
			q.upgradeTried[draft.Media] = now
			if err != nil {
				slog.Warn("upgrade a liked bulk draft", "media", draft.Media, "error", err)
			}
		}
	}
	return nil
}

// upgrade queues a liked draft's upgrade as the account's preferences choose, reporting whether it
// could.
func (q *Queue) upgrade(ctx context.Context, a store.Account, prefs store.Preferences, id int64) (bool, error) {
	item, err := q.db.Media(ctx, a.ID, id)
	if err != nil {
		return false, err
	}
	if prefs.DraftUpgrade() == store.DraftModeRemake {
		if started, err := q.remakeLiked(ctx, a, item); err != nil || started {
			return started, err
		}
	}
	size := ""
	if prefs.UpscaleSize != nil {
		size = *prefs.UpscaleSize
	}
	return q.UpscaleIdle(ctx, a, item, size, store.UpgradeOrigin.Ref)
}

// remakeLiked queues a native higher-res remake of item (same model, prompt, LoRAs and seed),
// returning false so the caller can fall back to upscaling when the model has no native
// resolution above ~1K, or the picture can't be made again: its mask isn't kept, or a reference is gone.
func (q *Queue) remakeLiked(ctx context.Context, a store.Account, item store.Media) (bool, error) {
	prompt := cmp.Or(item.Settings.Sent, item.Prompt)
	if prompt == "" || item.Model == "" {
		return false, nil
	}
	if masked, err := q.db.MaskedImage(ctx, a.ID, item.ID); err != nil || masked {
		return false, err
	}
	if err := q.SourceKept(ctx, a.ID, item); errors.Is(err, ErrSourceGone) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	neg := cmp.Or(item.Settings.SentNegative, item.Settings.Negative)
	made, err := q.db.MediaPromptHistory(ctx, a.ID, item.ID)
	if err != nil {
		return false, err
	}
	history := made.Written()
	if last, _ := history.Words(); last != strings.TrimSpace(prompt) {
		history = made.LedTo(prompt, neg)
	}
	if q.ProviderOf("image", item.Model) == store.ProviderCloud {
		var resolutions []string
		if q.cloudResolutions != nil {
			resolutions = q.cloudResolutions(item.Model)
		}
		// A draft that names none is the model's smallest.
		if at := max(0, slices.Index(resolutions, item.Settings.Resolution)); at >= len(resolutions)-1 {
			return false, nil
		}
		job, err := q.ReuseJob(ctx, item, Reuse{
			Prompt:   &prompt,
			SameSeed: true,
			Count:    1,
			Enhance:  "off",
			Settings: store.Settings{Resolution: resolutions[len(resolutions)-1], Negative: neg},
		})
		if err != nil {
			return false, nil
		}
		job.Origin, job.OriginRef = store.UpgradeOrigin.Kind, store.UpgradeOrigin.Ref
		job.History = history
		_, err = q.Admit(ctx, a, job)
		return err == nil, err
	}
	card, _, err := q.knownCard(ctx, item.Model)
	if err != nil {
		return false, err
	}
	caps := ModelCapabilities(card)
	targetArea := caps.Area()
	if targetArea <= DraftThreshold && caps.MaxPixels > DraftThreshold {
		targetArea = min(caps.MaxPixels, remakeFallbackPixels)
	}
	if targetArea <= DraftThreshold {
		return false, nil
	}
	targetSize := caps.Fit(float64(item.Width)/float64(item.Height), targetArea)
	tw, th := radiance.Size(targetSize)
	if tw <= 0 || th <= 0 || tw*th <= item.Width*item.Height {
		return false, nil
	}
	job, err := q.ReuseJob(ctx, item, Reuse{
		Prompt:   &prompt,
		SameSeed: true,
		Count:    1,
		Enhance:  "off",
		Settings: store.Settings{Size: targetSize, Negative: neg},
	})
	if err != nil {
		return false, nil
	}
	job.Origin, job.OriginRef = store.UpgradeOrigin.Kind, store.UpgradeOrigin.Ref
	job.History = history
	_, err = q.Admit(ctx, a, job)
	return err == nil, err
}
