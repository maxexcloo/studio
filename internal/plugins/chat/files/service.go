// Package files keeps the PDFs and text files a chat's messages attach: it takes and serves them, gives them
// to a model as it reads them, and clears those nothing attaches.
package files

import (
	"sync"
	"sync/atomic"

	"github.com/maxexcloo/studio/internal/assistant"
)

// Service keeps the files. Chat has one, for the lock.
type Service struct {
	*assistant.Service
	lastCleaned atomic.Int64
	// disk is held while a file is kept or removed, so none goes as another upload of it arrives.
	disk sync.Mutex
}

func New(a *assistant.Service) *Service { return &Service{Service: a} }
