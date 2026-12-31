// Package turn answers a chat's messages: a turn runs from the person's message, sent, edited or queued, through
// its model's rounds and the tool calls they make, to the saved reply and what is written after it. It also
// steers, stops and resumes turns, and runs a call again as the person's own.
//
// It makes new chats too, even one no message comes with. Most are made with their first message, whose turn starts
// at once and without which the chat goes as if never made, and every chat settles its model and instructions alike.
package turn

import (
	"context"
	"sync"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/plugins/chat/origin"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Parts are the parts of Chat a turn draws on.
type Parts struct {
	Files         *files.Service
	Conversations *conversations.Service
	Calls         *calls.Service
	Origin        *origin.Service
	Writer        *writer.Service
	Briefing      *briefing.Service
	Answering     *answering.Service
	Runner        *runner.Service
}

// Service runs the turns. Chat has one, as it knows which are running.
type Service struct {
	*assistant.Service
	files         *files.Service
	conversations *conversations.Service
	calls         *calls.Service
	origin        *origin.Service
	writer        *writer.Service
	briefing      *briefing.Service
	answering     *answering.Service
	runner        *runner.Service
	// mu guards stopping and running. A turn starting holds it until it is running, so nothing
	// starts once Studio stops and a turn the store calls running can be stopped.
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
	// running stops each conversation's running turn, by conversation.
	running map[string]context.CancelCauseFunc
	limits  limits
}

func New(a *assistant.Service, p Parts) *Service {
	return &Service{Service: a, files: p.Files, conversations: p.Conversations, calls: p.Calls, origin: p.Origin, writer: p.Writer,
		briefing: p.Briefing, answering: p.Answering, runner: p.Runner, running: map[string]context.CancelCauseFunc{}}
}

// Shutdown waits for Studio to stop, starts nothing more and returns once every turn has ended.
func (s *Service) Shutdown(ctx context.Context) {
	<-ctx.Done()
	s.mu.Lock()
	s.stopping = true
	s.mu.Unlock()
	s.wait()
}

// wait returns once every turn has ended, and then what their calls left running, which only a turn starts.
func (s *Service) wait() {
	s.wg.Wait()
	s.runner.Wait()
}

// mayUse checks that the account may still chat with a model.
func (s *Service) mayUse(ctx context.Context, a accounts.Account, id string) error {
	if !modelnames.IsCloud(id) {
		return s.Store.Accounts.CheckModel(ctx, a, id)
	}
	models, err := s.CloudModels(ctx, a)
	if err == nil {
		_, err = assistant.ChatModel(models, id)
	}
	return err
}
