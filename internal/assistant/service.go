// Package assistant is the writing and image reading Studio's text models do for its screens, tools
// and jobs: Enhance, suggestions, changes, variations, motion, recreations, moodboards, inspections,
// characters, storyboard shots and Iterate's steps. It is part of every Studio, as Library is.
// Chat's conversations are the Chat plugin's, which builds on it.
//
// Its chat_recreations table keeps the name it had as Chat's, whose frozen migrations also make it.
//
// Suggestions asked for are always finished in the background and saved with their item
// (media_suggestions), whoever asked having left or not.
//
// Iterate rewrites the prompt to make a change, never pasting the instruction into it.
package assistant

import (
	"context"
	"errors"
	"net/http"
	"sync"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/tools"
	"github.com/maxexcloo/studio/internal/wording"
)

var (
	nextStepsReady  = events.Of[nextStepsWritten]("assistant.next-steps")
	recreationReady = events.Of[recreation]("assistant.recreation")
	trailStepReady  = events.Of[trailStepWritten]("assistant.trail-step")
)

var (
	ErrInput    = errors.New("Invalid assistant input")
	ErrStopping = errors.New("Studio is stopping")
)

// Service writes and reads images with the account's text models.
type Service struct {
	plugin.Services
	saved savedSteps
	// mu guards stopping and recreating.
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
	// recreating holds the recreations being written, by item and model.
	recreating map[string]bool
	// enhanced keeps the prompts written for jobs that ask for enhancement.
	enhanced enhanceMemo
	// preloadSem bounds concurrent background next-steps preloads on new media.
	preloadSem chan struct{}
}

func New(deps plugin.Services) *Service {
	return &Service{Services: deps, saved: savedSteps{items: map[savedKey]saved{}, writing: map[savedKey]uint64{}, latest: map[savedKey]uint64{}},
		recreating: map[string]bool{}, preloadSem: make(chan struct{}, 2)}
}

// Texts chooses and asks the text models an account writes with.
func (s *Service) Texts() choosing.Writers { return tools.Texts(s.Services) }

// Shutdown waits for ctx to end, then takes no more background writing and waits for what is under way.
func (s *Service) Shutdown(ctx context.Context) {
	<-ctx.Done()
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.wg.Wait()
}

// Answer is an error as a route answers it: the assistant's own with their statuses, others as Studio's.
func Answer(err error) error {
	switch {
	case errors.Is(err, choosing.ErrModel), errors.Is(err, ErrGeneration), errors.Is(err, ErrInput), errors.Is(err, templates.ErrUnknown):
		return plugin.InputError(err.Error())
	case errors.Is(err, radiance.ErrRefused):
		return plugin.Refuse(http.StatusBadGateway, radiance.ErrRefused.Error())
	case errors.Is(err, ErrReply):
		return plugin.Refuse(http.StatusBadGateway, err.Error())
	case errors.Is(err, context.DeadlineExceeded):
		return plugin.Refuse(http.StatusGatewayTimeout, "The text model took too long to answer")
	case errors.Is(err, choosing.ErrUnavailable), errors.Is(err, choosing.ErrNoVision), errors.Is(err, ErrStopping):
		return plugin.Refuse(http.StatusServiceUnavailable, err.Error())
	}
	return plugin.Missing(err, "Item not found")
}

func respond(w http.ResponseWriter, err error) bool { return plugin.Respond(w, Answer(err), "") }

// Because puts a server's reason on the line after what, or leaves it out when it isn't safe to show.
func Because(what, reason string) string {
	if reason = radiance.SafeMessage(reason); reason == "" {
		return what
	}
	return what + "\n" + wording.Truncate(reason, 300)
}

// Refused turns the assistant's own refusals into messages a tool caller can act on.
func Refused(value any, err error) (any, error) {
	for _, known := range []error{ErrInput, choosing.ErrModel, ErrGeneration, ErrReply, templates.ErrUnknown} {
		if errors.Is(err, known) {
			return nil, plugin.ToolError{Message: err.Error()}
		}
	}
	return value, err
}
