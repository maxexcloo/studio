package turn

import (
	"cmp"
	"log/slog"
	"regexp"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/radiance"
)

// limits is what cloud models have refused as too long since Studio started. A gateway's list may
// have a model's context wrong or missing, as for a route that picks one of several, and its size
// here is a guess, so what was refused says more than either.
type limits struct {
	mu    sync.Mutex
	known map[string]learnt
}

type learnt struct {
	limit int
	at    time.Time
}

// remembered is how long a refusal counts: a route may have met one small model among several, and
// a chat shouldn't stay cut for it.
const remembered = time.Hour

// saysLength matches a refusal that names its model's length, not one that only mentions a context.
var saysLength = regexp.MustCompile(`(?i)context.{0,12}(length|window|size|limit)|too long|too many tokens|shorter prompt|maximum.{0,30}tokens`)

// of is a model's context in tokens: what its card says, or less once it has refused more. 0 is not known.
func (l *limits) of(model radiance.Model) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	known := l.known[model.ID].limit
	if time.Since(l.known[model.ID].at) > remembered {
		known = 0
	}
	if known == 0 || model.MaxModelLen == 0 {
		return cmp.Or(known, model.MaxModelLen)
	}
	return min(known, model.MaxModelLen)
}

// refused is the context to fit a prompt to once the model has refused it as too long: a quarter
// less than was sent to a cloud model, remembered for its next turns where it said so plainly, or half
// a local model's, whose count was its own. 0 is for one that can't be told.
func (l *limits) refused(model radiance.Model, limit int, why string, sent []radiance.ChatMessage, tools []radiance.ChatTool) int {
	if !modelnames.IsCloud(model.ID) {
		return limit / 2
	}
	tokens, err := briefing.EstimateTokens(sent, tools)
	if err != nil {
		return limit / 2
	}
	limit = briefing.LimitOf(tokens * 3 / 4)
	if !saysLength.MatchString(why) {
		return limit
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.known == nil {
		l.known = map[string]learnt{}
	}
	l.known[model.ID] = learnt{limit, time.Now()}
	slog.Warn("Chat prompt too long for its model; fitting it to less", "model", model.ID, "sent", tokens, "limit", limit)
	return limit
}
