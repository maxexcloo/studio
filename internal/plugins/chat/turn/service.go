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
	"github.com/maxexcloo/studio/internal/llm/choosing"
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
	// mu guards stopping, running, starting and begun. It is never held while the store is written, so one
	// conversation's turn starting holds up no other's.
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
	// running stops each conversation's running turn, by conversation.
	running map[string]context.CancelCauseFunc
	// starting counts each conversation's turns that the store may call running before running can stop
	// them, and started tells who waits on mu that one has started or won't.
	starting map[string]int
	started  *sync.Cond
	// begun are the conversations whose turns began before Resume looked for those a shutdown cut, nil once it has.
	begun  map[string]bool
	limits limits
}

func New(a *assistant.Service, p Parts) *Service {
	s := &Service{Service: a, files: p.Files, conversations: p.Conversations, calls: p.Calls, origin: p.Origin, writer: p.Writer,
		briefing: p.Briefing, answering: p.Answering, runner: p.Runner, running: map[string]context.CancelCauseFunc{}, starting: map[string]int{}, begun: map[string]bool{}}
	s.started = sync.NewCond(&s.mu)
	return s
}

// start has Studio's stopping wait for a turn about to start in a conversation, or refuses it once Studio
// stops. The turn calls ready with what stops it as it goes to work, which ends with wg.Done, or with nil
// where it couldn't start.
func (s *Service) start(id string) (ready func(context.CancelCauseFunc), err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return nil, assistant.ErrStopping
	}
	s.wg.Add(1)
	s.starting[id]++
	if s.begun != nil {
		s.begun[id] = true
	}
	return func(stop context.CancelCauseFunc) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.starting[id]--; s.starting[id] == 0 {
			delete(s.starting, id)
		}
		if stop != nil {
			s.running[id] = stop
		} else {
			s.wg.Done()
		}
		s.started.Broadcast()
	}, nil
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
	models, err := s.Texts().CloudModels(ctx, a)
	if err == nil {
		_, err = choosing.ChatModel(models, id)
	}
	return err
}
