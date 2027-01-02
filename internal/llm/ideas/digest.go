package ideas

import (
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Recent work is summed up once there are leastRecent prompts, as fewer show no habit, and again after
// digestEvery new ones, so a run of requests shares one digest.
const (
	leastRecent  = 8
	digestEvery  = 10
	mostOverused = 8
	// happenedGist holds what happens in a clip from its start to its end (motion.Brief.Ideas).
	happenedGist = 640
)

var digestInstruction = prompts.Lines(`Below are a person's latest generation prompts, newest first. Name what they overuse, so the next ones can go elsewhere: up to 8 short phrases, most repeated first, each something that at least three of them share. Name only what is really there, by what it is rather than by quoting, and none where nothing recurs.`,
	prompts.Data("the prompts"), prompts.JSON(`{"overused": ["<phrase>"]}`))

// happenedInstruction sums up clips for ideas that start from a picture or another clip, which settle who
// is there, how they look and where: only what happens can differ, so only that is named.
var happenedInstruction = prompts.Lines(`Below is what happens in a person's latest clips, newest first. Name what keeps happening in them, so that something else happens in the next one: up to 8 short phrases, most repeated first, each something that at least three of them share in what happens or how it is filmed, and particular enough that the next clip could easily do otherwise. Leave out who is there, how they look and where they are. Name only what is really there, by what it is rather than by quoting, and none where nothing recurs.`,
	prompts.Data("the clips"), prompts.JSON(`{"overused": ["<phrase>"]}`))

// digest is what an account's recent work of one kind overuses, as of its newest prompt.
type digest struct {
	turn     chan struct{}
	newest   string
	overused []string
}

type digestKey struct {
	account int64
	kind    string
	// happened is a digest of what happens in clips alone.
	happened bool
}

// keptVectors bounds the embeddings kept, which recent work asks for again and again.
const keptVectors = 512

type vectorKey struct{ model, text string }

// Memory keeps digests and embeddings between calls, until Studio restarts. A nil one keeps nothing.
type Memory struct {
	mu      sync.Mutex
	digests map[digestKey]*digest
	vectors map[vectorKey][]float32
	order   []vectorKey
	// out is until when the embedding model isn't asked, as it lately didn't answer, and deferred until when
	// background work waits only a glance for it, as it lately didn't get its turn.
	out, deferred time.Time
}

func NewMemory() *Memory {
	return &Memory{digests: map[digestKey]*digest{}, vectors: map[vectorKey][]float32{}}
}

func (m *Memory) vector(model, text string) []float32 {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.vectors[vectorKey{model, text}]
}

func (m *Memory) keep(model, text string, vector []float32) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	key := vectorKey{model, text}
	if m.vectors[key] == nil {
		m.order = append(m.order, key)
	}
	m.vectors[key] = vector
	for len(m.order) > keptVectors {
		delete(m.vectors, m.order[0])
		m.order = m.order[1:]
	}
}

// resting reports whether the embedding model lately didn't answer, so that one that is out is waited for
// once rather than at every step.
func (m *Memory) resting() bool {
	if m == nil {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return time.Now().Before(m.out)
}

// deferring reports whether background embeddings lately ran out of time waiting for their turn.
func (m *Memory) deferring() bool {
	if m == nil {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return time.Now().Before(m.deferred)
}

// wait keeps background work from waiting its full turn again at once.
func (m *Memory) wait() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.deferred = time.Now().Add(embedRest)
}

func (m *Memory) rest() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.out = time.Now().Add(embedRest)
}

func (m *Memory) digest(key digestKey) *digest {
	if m == nil {
		return &digest{turn: make(chan struct{}, 1)}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.digests[key] == nil {
		m.digests[key] = &digest{turn: make(chan struct{}, 1)}
	}
	return m.digests[key]
}

// Overused is what the brief's recent work overuses, for ideas or for a writer that adds detail of its
// own to a prompt, and what to note in Prompt History where it couldn't be summed up.
func (c Compiler) Overused(ctx context.Context, b Brief) (phrases []string, lost string) {
	if c.Ask == nil || len(b.Recent) < leastRecent {
		return nil, ""
	}
	const missed = "Recent work couldn't be summed up, so nothing was steered from it"
	instruction, happened, most := digestInstruction, b.Opens != "", gist
	if happened {
		instruction, most = happenedInstruction, happenedGist
	}
	d := c.Memory.digest(digestKey{b.Account, b.Kind, happened})
	// Calls made at once share one digest.
	select {
	case d.turn <- struct{}{}:
	case <-ctx.Done():
		return nil, missed
	}
	defer func() { <-d.turn }()
	if at := slices.Index(b.Recent, d.newest); d.newest != "" && at >= 0 && at < digestEvery {
		return d.overused, ""
	}
	var shown []string
	for _, prompt := range b.Recent[:min(shownRecent, len(b.Recent))] {
		shown = append(shown, "- "+wording.Line(prompt, most))
	}
	reply, _, err := asking.Write(asking.WithJob(ctx, "ideas-digest"), []radiance.ChatMessage{{Role: "system", Content: instruction}, {Role: "user", Content: strings.Join(shown, "\n")}},
		c.Ask, func(reply *struct{ Overused []string }) string {
			if reply.Overused == nil {
				return `Your reply had no "overused" list.`
			}
			return ""
		})
	if err != nil {
		slog.Warn("Studio could not sum up what recent work overuses", "error", err)
		return nil, missed
	}
	for _, phrase := range reply.Overused {
		if phrase = wording.Line(phrase, 80); phrase != "" && len(phrases) < mostOverused {
			phrases = append(phrases, phrase)
		}
	}
	d.newest, d.overused = b.Recent[0], phrases
	return phrases, ""
}
