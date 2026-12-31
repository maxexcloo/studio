package radiance

import (
	"context"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Samples is told how a client's requests ran, by whoever keeps count of them.
type Samples interface {
	// Ran takes how a request made with ctx ran. Its Kind is what was asked for, chat, embed or mask, as the
	// client knows nothing of the work it is for.
	Ran(ctx context.Context, s statistics.ModelSample)
	// Unmeasured says a request ran that has no sample, as Radiance ended it for another model.
	Unmeasured(ctx context.Context)
}

// timing is what a request's stream says of how it ran.
type timing struct {
	start time.Time
	// first is when the first token arrived, firstAnswer when the first visible answer token
	// arrived after reasoning, and loaded whether the request waited for a load.
	first, firstAnswer     time.Time
	reasoned, loaded       bool
	prompt, output, cached int
	server                 serverTimings
}

// serverTimings are the timings Radiance ends a streamed reply with. Its rates count neither the
// network nor the tokens its prefix cache held.
type serverTimings struct {
	PromptMs   float64 `json:"prompt_ms"`
	PrefillTPS float64 `json:"prompt_per_second"`
	DecodeTPS  float64 `json:"predicted_per_second"`
}

func (t *timing) token() {
	if t.first.IsZero() {
		t.first = time.Now()
	}
}

func (t *timing) reasoning() {
	t.reasoned = true
	t.token()
}

func (t *timing) answer() {
	t.token()
	if t.reasoned && t.firstAnswer.IsZero() {
		t.firstAnswer = time.Now()
	}
}

// burst is the shortest stream whose rate says how fast a model writes, rather than how a
// gateway flushes a reply it held.
const burst = 100 * time.Millisecond

// sample tells Samples how a request to model ran. One Radiance couldn't take yet isn't, nor one
// it ended for another model, which callers send again.
func (c *Client) sample(ctx context.Context, model, kind string, t timing, err error) {
	if c.Samples == nil {
		return
	}
	if c.upstream == "" {
		if MadeWay(err) {
			c.Samples.Unmeasured(ctx)
			return
		}
		if _, again := Again(err); again {
			return
		}
	}
	s := statistics.ModelSample{Model: model, Provider: provenance.ProviderRadiance, Kind: kind, Duration: time.Since(t.start),
		PromptTokens: t.prompt, OutputTokens: t.output, CachedTokens: t.cached, PrefillTPS: t.server.PrefillTPS, DecodeTPS: t.server.DecodeTPS, Succeeded: err == nil}
	if c.upstream != "" {
		s.Model, s.Provider = modelnames.CloudID(model), provenance.ProviderCloud
	}
	if !t.first.IsZero() {
		s.TTFT = t.first.Sub(t.start)
		if writing := time.Since(t.first); s.DecodeTPS == 0 && t.output > 1 && writing >= burst {
			s.DecodeTPS = float64(t.output-1) / writing.Seconds()
		}
	}
	if !t.firstAnswer.IsZero() {
		s.FirstAnswer = t.firstAnswer.Sub(t.start)
	}
	if t.loaded {
		// Radiance's own prompt time starts once the model is open, so the rest was the load.
		waited := s.TTFT
		prompt := time.Duration(t.server.PromptMs * float64(time.Millisecond))
		if prompt > 0 && prompt < waited {
			s.TTFT = prompt
			s.Load = waited - prompt
			s.Duration -= s.Load
			if s.FirstAnswer > s.Load {
				s.FirstAnswer -= s.Load
			}
		}
	}
	c.Samples.Ran(ctx, s)
}
