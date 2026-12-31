package jobrequest

import (
	"cmp"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/store/jobs"
)

// RadianceParams is the request job sends Radiance, naming the pool member it runs on.
func RadianceParams(job jobs.Job) (map[string]json.RawMessage, error) {
	var request map[string]json.RawMessage
	if err := json.Unmarshal(job.Request, &request); err != nil {
		return nil, err
	}
	if request == nil {
		request = make(map[string]json.RawMessage)
	}
	model, err := json.Marshal(cmp.Or(job.Member, job.Model))
	request["model"] = model
	if job.Background() {
		// Radiance admits Dream's requests after what people wait for.
		request["priority"] = json.RawMessage("-1")
	}
	if job.Kind == "video" {
		holdClipSeed(request)
	}
	return request, err
}

// holdClipSeed brings a clip's seed Radiance can't hold down to one it can: it reads one as a double,
// exact only below 2^53. Each part takes the next seed, so the last part's must be exact too. A seed
// always comes down to the same one, and a run's record says it.
func holdClipSeed(request map[string]json.RawMessage) {
	const inexact, lowered = 1 << 53, 1 << 52
	var seed uint64
	if json.Unmarshal(request["seed"], &seed) == nil && seed >= inexact-uint64(len(ClipParts(request))) {
		request["seed"], _ = json.Marshal(seed % lowered)
	}
}
