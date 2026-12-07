package httpapi

import (
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

type submitProblem struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// checkJob runs the same admission checks as submitting, the cloud daily limit included, and
// names the request field each problem concerns, so the composer can block Generate inline.
func (a API) checkJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	job, ok := jobInput(w, r)
	if !ok {
		return
	}
	problems := []submitProblem{}
	err := a.Queue.Check(r.Context(), session.Account, job)
	var field queue.FieldError
	switch {
	case err == nil:
	case errors.As(err, &field):
		problems = append(problems, submitProblem{field.Field, err.Error()})
	case errors.Is(err, queue.ErrUnknownKind):
		problems = append(problems, submitProblem{"kind", err.Error()})
	case errors.Is(err, queue.ErrInvalidJob), errors.Is(err, queue.ErrReference), errors.Is(err, queue.ErrDailyLimit),
		errors.Is(err, store.ErrForbidden), errors.Is(err, store.ErrModelAccess), errors.As(err, new(store.FeatureError)):
		problems = append(problems, submitProblem{"request", err.Error()})
	default:
		if !lookup(w, err) {
			return
		}
	}
	plugin.JSON(w, http.StatusOK, map[string][]submitProblem{"problems": problems})
}
