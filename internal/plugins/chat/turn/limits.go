package turn

import (
	"cmp"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/llm/conversing"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
)

// limits is the contexts cloud models have said they have in refusing a prompt. A gateway's list may
// have a model's wrong or missing, as for a route that picks one of several. What is learnt cuts every
// chat on the model, so only a refusal that is plainly about its context teaches anything.
type limits struct {
	mu    sync.Mutex
	known map[string]learnt
}

type learnt struct {
	limit int
	at    time.Time
}

const (
	// remembered is how long a refusal counts: a route may have met one small model among several, and
	// a chat shouldn't stay cut for it.
	remembered = time.Hour
	// leastLearnt is the smallest context learnt. Cloud models that chat have more, so a smaller one
	// says the refusal was about something else, and shrinks that turn alone.
	leastLearnt = 32000
)

var (
	// overBy and stated find the context a refusal states: "210000 tokens > 200000 maximum", or
	// "maximum context length is 128,000 tokens".
	overBy = regexp.MustCompile(`tokens? > ([0-9][0-9,]*)`)
	stated = regexp.MustCompile(`(?i)(?:context (?:length|window|size|limit)|maximum|limit)[^0-9.]{0,40}([0-9][0-9,]*) ?(k?) ?tokens`)
	// namesContext matches a refusal about the model's context that states no number, not one of a
	// file, a name or a picture that is too long.
	namesContext = regexp.MustCompile(`(?i)context.{0,12}(?:length|window|size|limit)|too many (?:input |prompt )?tokens|maximum[^.]{0,30}tokens`)
)

// statedLimit is the context in tokens a refusal states, 0 for one that states none.
func statedLimit(why string) int {
	found := overBy.FindStringSubmatch(why)
	if found == nil {
		found = stated.FindStringSubmatch(why)
	}
	if found == nil {
		return 0
	}
	tokens, _ := strconv.Atoi(strings.ReplaceAll(found[1], ",", ""))
	if len(found) > 2 && found[2] != "" {
		tokens *= 1000
	}
	return tokens
}

// of is a model's context in tokens: what its card says, or less once it has said so itself. 0 is not known.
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

// refused is the context to fit a turn to once its model has refused what it sent as too long: at
// least a quarter less for a cloud model, or half a local one's, whose count was its own. What the
// refusal says of a cloud model's context is remembered for its next turns. 0 is for one that can't be told.
func (l *limits) refused(model radiance.Model, limit int, why string, sent []radiance.ChatMessage, tools []radiance.ChatTool) int {
	tokens, err := conversing.EstimateTokens(sent, tools)
	if err != nil || !modelnames.IsCloud(model.ID) {
		return limit / 2
	}
	less := conversing.LimitOf(tokens * 3 / 4)
	says := statedLimit(why)
	learns := says
	// The size sent is a guess at a quarter of its characters. Where it is near what the model states,
	// or the model states nothing, it was too low, so the next turns aim for less too.
	if says == 0 && namesContext.MatchString(why) || says > 0 && tokens > conversing.ContextRoom(says)/2 {
		learns = less
		if says > 0 {
			learns = min(says, less)
		}
	}
	if learns >= leastLearnt {
		l.mu.Lock()
		if l.known == nil {
			l.known = map[string]learnt{}
		}
		l.known[model.ID] = learnt{learns, time.Now()}
		l.mu.Unlock()
	}
	slog.Warn("Chat prompt too long for its model; fitting it to less", "model", model.ID, "sent", tokens, "states", says, "learnt", learns >= leastLearnt)
	if says > 0 {
		return min(says, less)
	}
	return less
}
