package jobrequest

import (
	"context"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type batchKey struct{}

// WithBatch names all the jobs those admitted under ctx run beside, such as the images a comparison
// holds for later, so that they draft alike.
func WithBatch(ctx context.Context, jobs []jobs.Job) context.Context {
	return context.WithValue(ctx, batchKey{}, jobs)
}

type originKey struct{}

type jobOrigin struct {
	provenance.Origin
	run string
}

// WithOrigin marks the jobs queued under ctx with who asked, such as a chat or an MCP client, and
// gathers their results into run, such as a chat turn, when it is set.
func WithOrigin(ctx context.Context, from provenance.Origin, run string) context.Context {
	return context.WithValue(ctx, originKey{}, jobOrigin{from, run})
}

// From is who WithOrigin said asked under ctx, its Kind empty for Studio's own screens.
func From(ctx context.Context) provenance.Origin {
	from, _ := ctx.Value(originKey{}).(jobOrigin)
	return from.Origin
}

// Run is the run WithOrigin gave ctx, such as a conversation's turn, or "".
func Run(ctx context.Context) string {
	from, _ := ctx.Value(originKey{}).(jobOrigin)
	return from.run
}

// Attribute gives a job that says nothing of who asked for it what WithOrigin said under ctx.
func Attribute(ctx context.Context, job *jobs.Job) {
	if from, ok := ctx.Value(originKey{}).(jobOrigin); ok && job.Origin == "" {
		job.Origin, job.OriginRef, job.OriginDetail = from.Kind, from.Ref, from.Detail
		if job.SetID == nil && job.Run == "" {
			job.Run = from.run
		}
	}
}

type runTitleKey struct{}

// WithRunTitle names the runs queued under ctx whose call gives no title.
func WithRunTitle(ctx context.Context, title string) context.Context {
	return context.WithValue(ctx, runTitleKey{}, title)
}

// RunTitle is the title WithRunTitle gave ctx, or "".
func RunTitle(ctx context.Context) string {
	title, _ := ctx.Value(runTitleKey{}).(string)
	return title
}

type askedKey struct{}

// WithAsked gives the jobs queued under ctx the words they were asked for with, such as the chat
// message, which Fitter.CheckWords reads beside their prompts.
func WithAsked(ctx context.Context, words ...string) context.Context {
	return context.WithValue(ctx, askedKey{}, words)
}

type movingKey struct{}

// WithMoving marks a job prepared under ctx as one moving to another model.
func WithMoving(ctx context.Context) context.Context {
	return context.WithValue(ctx, movingKey{}, true)
}

// Moving reports whether WithMoving marked ctx.
func Moving(ctx context.Context) bool { return ctx.Value(movingKey{}) != nil }
