// Package generate is asking Studio to make something: the models an account may choose, a request's checks and
// estimate, submitting it, upscales, the saved characters it may show and the voices it may clone, as routes for the web app and as tools
// for Chat and MCP. Both hand the request to internal/generation, which chooses and checks alike for every
// caller, and put its answer, or refusal, in their own form. How a model is chosen or a request mended belongs
// there, not here.
//
// A job once it is queued is activity's, and what it made the gallery's.
package generate

import (
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

// API is the part of Studio's API for making things.
type API struct {
	DB       *store.Store
	Events   *events.Hub
	Media    *media.Files
	Queue    *queue.Queue
	Radiance *radiance.Client
	// Generation chooses models and makes jobs of requests.
	Generation generation.Service
}

// Routes are the models there are to choose from, then what is asked of them, then the characters it may show and the voices it may clone.
func (a API) Routes() []core.Route {
	return []core.Route{
		{Pattern: "GET /api/models", Handler: plugin.Handle(a.models)},
		{Pattern: "GET /api/models/times", Handler: plugin.Handle(a.modelTimes)},
		{Pattern: "GET /api/audio/voices", Handler: plugin.Handle(a.libraryVoices)},
		{Pattern: "GET /api/upscale", Handler: plugin.Handle(a.upscaleOptions)},
		{Pattern: "POST /api/jobs", Handler: plugin.Raw[jobForm, jobs.Job]("json", a.createJob)},
		{Pattern: "POST /api/jobs/check", Handler: withJob(a.checkJob)},
		{Pattern: "POST /api/estimate", Handler: withJob(a.estimate)},
		{Pattern: "GET /api/characters", Handler: plugin.Handle(a.characters)},
		{Pattern: "POST /api/characters", Handler: plugin.Handle(a.createCharacter)},
		{Pattern: "POST /api/characters/pictures", Handler: plugin.HandleStatus(http.StatusAccepted, a.createCharacterPicture)},
		{Pattern: "PUT /api/characters/{id}", Handler: plugin.Handle(a.saveCharacter)},
		{Pattern: "DELETE /api/characters/{id}", Handler: plugin.Handle(a.deleteCharacter)},
		{Pattern: "GET /api/voices", Handler: plugin.Handle(a.savedVoices)},
		{Pattern: "POST /api/voices", Handler: plugin.Handle(a.createVoice)},
		{Pattern: "POST /api/voices/starter", Handler: plugin.Handle(a.addStarterVoice)},
		{Pattern: "PUT /api/voices/{id}", Handler: plugin.Handle(a.saveVoice)},
		{Pattern: "DELETE /api/voices/{id}", Handler: plugin.Handle(a.deleteVoice)},
	}
}

// generationError answers what generation refuses: a request to mend with 400, and a clip whose
// frame can't be read with 422.
func generationError(err error) error {
	if e, ok := errors.AsType[generation.Invalid](err); ok {
		return plugin.Refuse(http.StatusBadRequest, e.Reason)
	}
	if e, ok := errors.AsType[generation.Unavailable](err); ok {
		return plugin.Refuse(http.StatusBadRequest, e.Message)
	}
	if errors.Is(err, media.ErrFrame) {
		return plugin.Refuse(http.StatusUnprocessableEntity, err.Error())
	}
	return core.ItemError(err)
}
