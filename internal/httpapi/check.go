package httpapi

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// withJob serves a call on the job a request describes, which can be larger than plugin.Handle reads.
func withJob[Out any](call plugin.Call[jobs.Job, Out]) plugin.Handler {
	return plugin.Raw[jobForm, Out]("json", func(w http.ResponseWriter, r *http.Request, account accounts.Account) {
		job, _, ok := jobInput(w, r)
		if !ok {
			return
		}
		if out, err := call(r.Context(), account, job); plugin.Respond(w, core.ItemError(err), "") {
			plugin.JSON(w, http.StatusOK, out)
		}
	})
}

type jobCheck struct {
	Problems []submitProblem `json:"problems"`
}

type submitProblem struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// checkJob runs the same admission checks as submitting and
// names the request field each problem concerns, so the composer can block Generate inline.
func (a API) checkJob(ctx context.Context, account accounts.Account, job jobs.Job) (jobCheck, error) {
	// Submitting swaps a starting clip for its last frame, which the check doesn't save.
	clip, _, err := a.Media.StartClip(ctx, account.ID, job)
	if err != nil {
		return jobCheck{}, err
	}
	if clip >= 0 {
		job.References = slices.Delete(job.References, clip, clip+1)
	}
	field := ""
	err = a.Queue.Check(ctx, account, job)
	if refused, ok := errors.AsType[failures.FieldError](err); ok {
		field = refused.Field
	} else {
		switch {
		case err == nil:
			return jobCheck{[]submitProblem{}}, nil
		case errors.Is(err, failures.ErrUnknownKind):
			field = "kind"
		case failures.Refusal(err):
			field = "request"
		default:
			return jobCheck{}, err
		}
	}
	return jobCheck{[]submitProblem{{field, err.Error()}}}, nil
}
