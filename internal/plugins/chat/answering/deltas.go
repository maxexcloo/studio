package answering

import (
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const deltaInterval = 50 * time.Millisecond

const deltaCharacters = 200

type deltaBatch struct {
	mu         sync.Mutex
	text       strings.Builder
	count      int
	publish    func(string)
	stop, done chan struct{}
}

func BatchDeltas(publish func(string)) *deltaBatch {
	b := &deltaBatch{publish: publish, stop: make(chan struct{}), done: make(chan struct{})}
	tick := time.NewTicker(deltaInterval)
	go func() {
		defer close(b.done)
		defer tick.Stop()
		for {
			select {
			case <-tick.C:
				b.mu.Lock()
				b.flush()
				b.mu.Unlock()
			case <-b.stop:
				return
			}
		}
	}()
	return b
}

func (b *deltaBatch) Add(text string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.text.WriteString(text)
	b.count += utf8.RuneCountInString(text)
	if b.count >= deltaCharacters {
		b.flush()
	}
}

func (b *deltaBatch) flush() {
	if b.count == 0 {
		return
	}
	b.publish(b.text.String())
	b.text.Reset()
	b.count = 0
}

func (b *deltaBatch) Close() {
	close(b.stop)
	<-b.done
	b.mu.Lock()
	defer b.mu.Unlock()
	b.flush()
}
