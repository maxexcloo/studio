package queue

import (
	"cmp"
	"context"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// draftThreshold is the pixel ceiling for a ~1K draft image (StandardPixels with a 5% rounding margin),
// and remakeFallbackPixels (~1.5K) is the native remake target for models whose default is 1K but
// whose card allows larger output.
const (
	draftThreshold       = StandardPixels * 105 / 100
	remakeFallbackPixels = 2_100_000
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

// applyDraftSize scales a bulk image job down to ~1K when the batch meets the account's Images Bulk Draft threshold.
func (q *Queue) applyDraftSize(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage, batchImages int) error {
	if job.Route() != "image" || job.Action == "upscale" {
		return nil
	}
	prefs, err := q.db.Preferences(ctx, a.ID)
	if err != nil {
		return err
	}
	minImages, _ := prefs.DraftThreshold()
	if minImages <= 0 {
		return nil
	}
	var count int
	_ = json.Unmarshal(params["n"], &count)
	if max(batchImages, count) < minImages {
		return nil
	}
	if job.Provider == store.ProviderCloud {
		var res string
		if json.Unmarshal(params["resolution"], &res) == nil && (res == "2k" || res == "4k") {
			params["resolution"], _ = json.Marshal("1k")
		}
		var size string
		if json.Unmarshal(params["size"], &size) == nil {
			if w, h := radiance.Size(size); w > 0 && h > 0 && w*h > draftThreshold {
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
	if w <= 0 || h <= 0 || w*h <= draftThreshold {
		return nil
	}
	draft := ModelCapabilities(card).Fit(float64(w)/float64(h), StandardPixels)
	if dw, dh := radiance.Size(draft); dw > 0 && dh > 0 && dw*dh < w*h {
		params["size"], _ = json.Marshal(draft)
	}
	return nil
}

// PromoteLiked queues a higher-res upgrade (upscale or native remake) for a liked ~1K draft image
// from a bulk run when the account has Images Bulk Draft turned on.
func (q *Queue) PromoteLiked(ctx context.Context, a store.Account, mediaID int64) error {
	prefs, err := q.db.Preferences(ctx, a.ID)
	if err != nil {
		return err
	}
	minImages, mode := prefs.DraftThreshold()
	if minImages <= 0 {
		return nil
	}
	item, err := q.db.Media(ctx, a.ID, mediaID)
	if err != nil || item.Kind != "image" || item.Hidden || item.Action == "upscale" {
		return nil
	}
	if item.Width <= 0 || item.Height <= 0 || item.Width*item.Height > draftThreshold {
		return nil
	}
	bulk, err := q.db.IsBulkImage(ctx, a.ID, mediaID, minImages)
	if err != nil || !bulk {
		return err
	}
	if mode == store.DraftModeRemake {
		handled, err := q.remakeLiked(ctx, a, item)
		if err != nil || handled {
			return err
		}
	}
	return q.upscaleLiked(ctx, a, prefs, item)
}

// remakeLiked queues a native higher-res remake of item (same model, prompt, LoRAs and seed),
// returning handled=false when the model has no native resolution above ~1K so the caller can fall
// back to upscaling.
func (q *Queue) remakeLiked(ctx context.Context, a store.Account, item store.Media) (bool, error) {
	if exists, err := q.db.HasDraftUpgrade(ctx, a.ID, item.ID, "recreate"); err != nil || exists {
		return true, err
	}
	prompt := cmp.Or(item.Settings.Sent, item.Prompt)
	if prompt == "" || item.Model == "" {
		return false, nil
	}
	neg := cmp.Or(item.Settings.SentNegative, item.Settings.Negative)
	if ReusedProvider("image", item.Model) == store.ProviderCloud {
		if item.Model != "grok-imagine-image-2.0" || item.Settings.Resolution == "2k" || item.Settings.Resolution == "4k" {
			return false, nil
		}
		job, err := ReuseJob(item, Reuse{
			Prompt:   &prompt,
			SameSeed: true,
			Count:    1,
			Enhance:  "off",
			Settings: store.Settings{Resolution: "2k", Negative: neg},
		})
		if err != nil {
			return false, nil
		}
		job.References = q.existingRefs(ctx, a.ID, item.Settings.References)
		_, err = q.Admit(ctx, a, job)
		return true, err
	}
	card, _, err := q.knownCard(ctx, item.Model)
	if err != nil {
		return false, err
	}
	caps := ModelCapabilities(card)
	targetArea := caps.Area()
	if targetArea <= draftThreshold && caps.MaxPixels > draftThreshold {
		targetArea = min(caps.MaxPixels, remakeFallbackPixels)
	}
	if targetArea <= draftThreshold {
		return false, nil
	}
	targetSize := caps.Fit(float64(item.Width)/float64(item.Height), targetArea)
	tw, th := radiance.Size(targetSize)
	if tw <= 0 || th <= 0 || tw*th <= item.Width*item.Height {
		return false, nil
	}
	job, err := ReuseJob(item, Reuse{
		Prompt:   &prompt,
		SameSeed: true,
		Count:    1,
		Enhance:  "off",
		Settings: store.Settings{Size: targetSize, Negative: neg},
	})
	if err != nil {
		return false, nil
	}
	job.References = q.existingRefs(ctx, a.ID, item.Settings.References)
	_, err = q.Admit(ctx, a, job)
	return true, err
}

// upscaleLiked queues an upscale of item with the account's preferred upscaler and size (default 2×).
func (q *Queue) upscaleLiked(ctx context.Context, a store.Account, prefs store.Preferences, item store.Media) error {
	if item.UpscaleID != nil {
		return nil
	}
	if exists, err := q.db.HasDraftUpgrade(ctx, a.ID, item.ID, "upscale"); err != nil || exists {
		return err
	}
	var chosenSize string
	if prefs.UpscaleSize != nil {
		chosenSize = *prefs.UpscaleSize
	}
	size, err := afterSize(chosenSize)
	if err != nil {
		size = upscaleInput{}
	}
	if size.Target != 0 && size.Target <= max(item.Width, item.Height) {
		return nil
	}
	scale := size.factor()
	if size.Target != 0 {
		scale = 0
	}
	options, err := q.UpscaleOptions(ctx, a)
	if err != nil {
		return err
	}
	engine, ok := options.Engine(false, scale)
	if !ok {
		return nil
	}
	request, _ := json.Marshal(size)
	id := item.ID
	_, err = q.Admit(ctx, a, store.Job{Kind: "upscale", Model: engine.ID, Request: request, ParentID: &id})
	return err
}

// existingRefs keeps only the reference media that still exist in the account's gallery.
func (q *Queue) existingRefs(ctx context.Context, account int64, refs []store.Reference) []store.Reference {
	if len(refs) == 0 {
		return nil
	}
	kept := slices.Clone(refs)
	return slices.DeleteFunc(kept, func(ref store.Reference) bool {
		_, err := q.db.Media(ctx, account, ref.ID)
		return err != nil
	})
}
