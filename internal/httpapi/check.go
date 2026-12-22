package httpapi

import (
	"errors"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
)

type submitProblem struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// checkJob runs the same admission checks as submitting, the cloud daily limit included, and
// names the request field each problem concerns, so the composer can block Generate inline.
func (a API) checkJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	job, _, ok := jobInput(w, r)
	if !ok {
		return
	}
	// Submitting swaps a starting clip for its last frame, which the check doesn't save.
	clip, _, err := a.Media.StartClip(r.Context(), session.Account.ID, job)
	if !lookup(w, err) {
		return
	}
	if clip >= 0 {
		job.References = slices.Delete(job.References, clip, clip+1)
	}
	problems := []submitProblem{}
	err = a.Queue.Check(r.Context(), session.Account, job)
	var field queue.FieldError
	switch {
	case err == nil:
	case errors.As(err, &field):
		problems = append(problems, submitProblem{field.Field, err.Error()})
	case errors.Is(err, queue.ErrUnknownKind):
		problems = append(problems, submitProblem{"kind", err.Error()})
	case queue.Refusal(err):
		problems = append(problems, submitProblem{"request", err.Error()})
	default:
		if !lookup(w, err) {
			return
		}
	}
	plugin.JSON(w, http.StatusOK, map[string][]submitProblem{"problems": problems})
}
