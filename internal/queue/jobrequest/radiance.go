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
	return request, err
}
