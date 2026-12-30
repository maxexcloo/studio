package chat

import (
	"context"
	"sync"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/files"
	"github.com/maxexcloo/studio/internal/plugins/chat/origin"
	"github.com/maxexcloo/studio/internal/plugins/chat/presets"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
)

// service is Chat's parts, which its routes, tools and tasks call. Each imports only those before it: wire,
// migrations, files, conversations, presets, calls, origin, writer, briefing and answering, which TestPartsImportOnlyThoseBefore checks.
type service struct {
	// Service is Chat's own, for its writing alone: the core assistant's runs everything in the background.
	*assistant.Service
	files         *files.Service
	conversations *conversations.Service
	presets       *presets.Service
	calls         *calls.Service
	origin        *origin.Service
	writer        *writer.Service
	briefing      *briefing.Service
	answering     *answering.Service
	// mu guards stopping, running and batches. A turn starting holds it until it is running, so nothing
	// starts once Studio stops and a turn the store calls running can be stopped.
	mu       sync.Mutex
	stopping bool
	wg       sync.WaitGroup
	// running stops each conversation's running turn, by conversation.
	running map[string]context.CancelCauseFunc
	// batches are the generate calls whose prompts are queueing one by one, by conversation.
	batches map[string]*batch
}

func newService(a *assistant.Service) *service {
	f := files.New(a)
	c := conversations.New(a, f)
	return &service{Service: a, files: f, conversations: c, presets: presets.New(a), calls: calls.New(a, c), origin: origin.New(a, c, f),
		writer: writer.New(a, c), briefing: briefing.New(a), answering: answering.New(a, c),
		running: map[string]context.CancelCauseFunc{}}
}
