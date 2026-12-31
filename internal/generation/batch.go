package generation

import (
	"context"
	"database/sql"
	"slices"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// Batch is one generate call whose prompts queue as each is written, through a call each. The calls
// keep the model, switch and mask the first settles on, and together stay within one call's limits.
// They run one at a time.
type Batch struct {
	// Record notes a prompt's jobs in the transaction that saves them, so none is ever queued
	// without it.
	Record func(context.Context, *sql.Tx, []jobs.Job) error
	// Pictured says its later prompts take a picture the first makes, so a model none is named for is one
	// that takes pictures, where there is one.
	Pictured bool

	jobs     []jobs.Job
	mask     string
	models   []string
	results  int
	switched bool
}

type batchKey struct{}

// batchCall is one call of a batch: a prompt to queue, or, where check is set, the settings of that
// many prompts to check.
type batchCall struct {
	*Batch
	check, copy int
}

func (c batchCall) record() func(context.Context, *sql.Tx, []jobs.Job) error {
	if c.Batch == nil {
		return nil
	}
	return c.Record
}

// Checking has a generate call under ctx check its settings for a number of prompts as queueing
// them would, whatever they turn out to say, and queue nothing.
func (b *Batch) Checking(ctx context.Context, prompts int) context.Context {
	return context.WithValue(ctx, batchKey{}, batchCall{Batch: b, check: prompts})
}

// Queueing has a generate call under ctx queue one of the batch's prompts and return every job the
// batch has queued. The same prompt again is another copy; the same copy again, as when a call is
// repeated, answers with the jobs it has.
func (b *Batch) Queueing(ctx context.Context, copy int) context.Context {
	return context.WithValue(ctx, batchKey{}, batchCall{Batch: b, copy: copy})
}

// Jobs are the jobs the batch has queued.
func (b *Batch) Jobs() []jobs.Job {
	return slices.Clone(b.jobs)
}
