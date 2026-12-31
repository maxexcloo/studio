package queue

import (
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// SetCloud sets what names the kind of media a cloud model makes, empty for any other model, and
// the resolutions it takes, smallest first, none where it lists none.
func (q *Queue) SetCloud(kind func(model string) string, resolutions func(model string) []string) {
	q.cloudKind, q.cloudResolutions = kind, resolutions
}

// cloudMakes is the kind of media a cloud model makes, by its name for one only the cloud serves and
// else as the gateway lists it, "" for a local one.
func (q *Queue) cloudMakes(model string) string {
	if kind := modelnames.HostedKind(model); kind != "" || q == nil || q.cloudKind == nil {
		return kind
	}
	return q.cloudKind(model)
}

// ProviderOf is the provider that makes a kind of media with a model: the cloud for one only it serves
// and those its gateway lists.
func (q *Queue) ProviderOf(kind, model string) provenance.Provider {
	if q.cloudMakes(model) == kind {
		return provenance.ProviderCloud
	}
	return provenance.ProviderRadiance
}
