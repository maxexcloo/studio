package jobrequest

import (
	"context"
	"encoding/json"
	"slices"
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// batchImageCount returns the total number of images admitted together in jobs, excluding a
// comparison whose variants deliberately vary size.
func batchImageCount(jobs []jobs.Job) int {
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

// CountImages adds a batch to the request under ctx and returns how many images the request makes
// so far, or in all where that is known, with an undo for a batch that is refused. A comparison
// counts alone, with those of its jobs held for later (WithBatch), so that its sides stay one size.
func CountImages(ctx context.Context, listed []jobs.Job) (int, func()) {
	if whole, ok := ctx.Value(batchKey{}).([]jobs.Job); ok {
		listed = whole
	}
	batch := batchImageCount(listed)
	r, ok := ctx.Value(requestKey{}).(*request)
	if !ok || batch == 0 || slices.ContainsFunc(listed, func(j jobs.Job) bool { return j.Origin == "compare" }) {
		return batch, func() {}
	}
	made := r.made.Add(int64(batch))
	return int(max(made, r.total.Load())), func() { r.made.Add(-int64(batch)) }
}
