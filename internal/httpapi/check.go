package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

type submitProblem struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// checkJob lists what would stop a submission, each with the request field it concerns, so the
// composer can block Generate inline. It queues nothing.
func (a API) checkJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	job, ok := jobInput(w, r)
	if !ok {
		return
	}
	problems := []submitProblem{}
	add := func(field, message string) { problems = append(problems, submitProblem{field, message}) }
	prepared, err := a.Queue.Prepare(r.Context(), session.Account, job)
	var field queue.FieldError
	switch {
	case err == nil:
	case errors.As(err, &field):
		add(field.Field, err.Error())
	case errors.Is(err, queue.ErrUnknownKind):
		add("kind", "Choose an image or video model")
	case errors.Is(err, queue.ErrInvalidJob) || errors.Is(err, queue.ErrReference) || errors.Is(err, store.ErrForbidden) ||
		errors.Is(err, store.ErrModelAccess) || errors.Is(err, queue.ErrAdapterAccess) || errors.Is(err, queue.ErrDailyLimit):
		add("request", err.Error())
	default:
		var syntax *json.SyntaxError
		if errors.As(err, &syntax) {
			add("request", "Provide a request object")
		} else if !lookup(w, err) {
			return
		}
	}
	if err == nil {
		problems = append(problems, a.capabilityProblems(r, session.Account, prepared)...)
	}
	send(w, http.StatusOK, map[string][]submitProblem{"problems": problems})
}

// capabilityProblems checks a prepared request against what the Radiance model card says it takes.
func (a API) capabilityProblems(r *http.Request, account store.Account, job store.Job) []submitProblem {
	problems := []submitProblem{}
	var params struct {
		Prompt       *string `json:"prompt"`
		ReferenceIDs []int64 `json:"referenceIds"`
		Sampler      string  `json:"sampler"`
	}
	_ = json.Unmarshal(job.Request, &params)
	if params.Prompt == nil || strings.TrimSpace(*params.Prompt) == "" {
		problems = append(problems, submitProblem{"request.prompt", "Describe what you want to create"})
	}
	if job.Kind != "image" && job.Kind != "video" {
		return problems
	}
	models, err := a.Radiance.Catalogue(r.Context(), a.DB, account)
	if err != nil {
		return append(problems, submitProblem{"model", "Radiance isn't reachable, so Studio can't check this model"})
	}
	index := slices.IndexFunc(models, func(m radiance.Model) bool { return m.ID == job.Model })
	if index < 0 {
		return append(problems, submitProblem{"model", "Choose an available model first"})
	}
	model := models[index]
	capabilities := queue.ModelCapabilities(model)
	switch {
	case capabilities.Kind != job.Kind:
		problems = append(problems, submitProblem{"kind", fmt.Sprintf("This model doesn't make %ss", job.Kind)})
	case job.Kind == "image" && len(params.ReferenceIDs) > 0 && !model.Capabilities.ImageEdit:
		problems = append(problems, submitProblem{"request.referenceIds", "This model doesn't take reference images"})
	case job.Kind == "video" && len(params.ReferenceIDs) > capabilities.References:
		problems = append(problems, submitProblem{"request.referenceIds",
			fmt.Sprintf("This model takes at most %d reference images", capabilities.References)})
	}
	if params.Sampler != "" && job.Kind == "video" && !slices.Contains(capabilities.Samplers, params.Sampler) {
		problems = append(problems, submitProblem{"request.sampler", "This model doesn't offer that sampler"})
	}
	return problems
}
