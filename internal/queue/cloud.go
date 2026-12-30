package queue

import (
	"context"

	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// SetCloud sets what names the kind of media a cloud model makes, empty for any other model, and
// the resolutions it takes, smallest first, none where it lists none.
func (q *Queue) SetCloud(kind func(model string) string, resolutions func(model string) []string) {
	q.cloudKind, q.cloudResolutions = kind, resolutions
}

// cloudMakes is the kind of media a cloud model makes, by its name for one only the cloud serves and
// else as the gateway lists it, "" for a local one.
func (q *Queue) cloudMakes(model string) string {
	if kind := radiance.HostedKind(model); kind != "" || q == nil || q.cloudKind == nil {
		return kind
	}
	return q.cloudKind(model)
}

// ProviderOf is the provider that makes a kind of media with a model: the cloud for one only it serves
// and those its gateway lists.
func (q *Queue) ProviderOf(kind, model string) store.Provider {
	if q.cloudMakes(model) == kind {
		return store.ProviderCloud
	}
	return store.ProviderRadiance
}

// Recreate queues reuse runs of the account's items in one batch (jobrequest.Reuser.Jobs), answering
// them and the items it skipped.
func (q *Queue) Recreate(ctx context.Context, a store.Account, ids []int64, r jobrequest.Reuse) ([]store.Job, []int64, error) {
	jobs, skipped, err := q.reuser.Jobs(ctx, a, ids, r)
	if err != nil {
		return nil, nil, err
	}
	return jobs, skipped, q.AdmitBatch(ctx, a, jobs, nil)
}
