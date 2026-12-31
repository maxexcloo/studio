package asking

import (
	"cmp"
	"context"
)

// A jobSetting is how a text job's calls are made. A job without one samples as its model does and
// writes as long a reply as its server allows.
type jobSetting struct {
	temperature *float64
	// tokens caps the reply, each adding room for every prompt the call writes (WithPrompts), and
	// least is as small as that grows from.
	tokens, each, least int
	// reads is a job that says what is there, or picks from it, so a preset's voice and sampling would only skew it.
	reads bool
	// several is a job whose one reply holds prompts or ideas a preset's Variety can keep apart or alike.
	several bool
}

// jobSettings is the one place a text job's temperature and reply cap are set. New scenes sample
// freely and a judge not at all. The rest keep their model's own, the only one Kimi takes.
var jobSettings = map[string]jobSetting{
	"benchmark":       {temperature: new(0.0), tokens: 200, reads: true},
	"caption":         {tokens: 400, reads: true},
	"character-check": {temperature: new(0.0), tokens: 300, reads: true},
	"chat":            {several: true},
	"chat-prompts":    {temperature: new(1.0), tokens: 500, each: 350, least: 2000},
	"describe":        {tokens: 800, reads: true},
	"dream":           {temperature: new(1.0), tokens: 1500},
	"enhance-batch":   {tokens: 500, each: 450, least: 2000},
	"ideas":           {temperature: new(1.0), tokens: 700, each: 90, least: 2500, several: true},
	"ideas-digest":    {tokens: 500, reads: true},
	"ideas-prompt":    {temperature: new(1.0), tokens: 500, each: 700, least: 2000},
	"inspect":         {tokens: 400, reads: true},
	"motion":          {tokens: 3000},
	"next-steps":      {tokens: 4500},
	"quality":         {tokens: 650, reads: true},
	"run-name":        {tokens: 300},
	"storyboard":      {tokens: 500, each: 350, least: 2000},
	"template-pick":   {reads: true},
	"vary":            {several: true},
}

// mostTokens is as long a reply as a job writing many prompts may ask for.
const mostTokens = 16000

type jobKey struct{}

type promptsKey struct{}

type uncappedKey struct{}

// WithJob names the job chat calls made with ctx do, such as title or motion: it sets their
// temperature and reply cap (jobSettings), and their performance samples are recorded under it.
func WithJob(ctx context.Context, job string) context.Context {
	return context.WithValue(ctx, jobKey{}, job)
}

// Job returns the job WithJob named on ctx, or chat.
func Job(ctx context.Context) string {
	job, _ := ctx.Value(jobKey{}).(string)
	return cmp.Or(job, "chat")
}

// WithPrompts says how many prompts each call made with ctx writes, for a job whose cap grows with
// them.
func WithPrompts(ctx context.Context, n int) context.Context {
	return context.WithValue(ctx, promptsKey{}, n)
}

// WithoutCap leaves a streamed reply's length to the model and its server, for a chat's own turn.
func WithoutCap(ctx context.Context) context.Context {
	return context.WithValue(ctx, uncappedKey{}, true)
}

// MaxTokens is the reply cap of ctx's job, uncapped after WithoutCap, or 0 where the job has none.
func MaxTokens(ctx context.Context) int {
	if ctx.Value(uncappedKey{}) != nil {
		return uncapped
	}
	set := jobSettings[Job(ctx)]
	n, _ := ctx.Value(promptsKey{}).(int)
	tokens := min(mostTokens, max(set.least, set.tokens+set.each*n))
	if tokens == 0 {
		return 0
	}
	return tokens + thinkingRoom[ReasoningEffort(ctx)]
}

const uncapped = -1

// Temperature is the sampling temperature WithSampling set on ctx, else its job's, or nil where the
// model keeps its own.
func Temperature(ctx context.Context) *float64 {
	if set, _ := ctx.Value(samplingKey{}).(sampling); set.temperature != nil {
		return set.temperature
	}
	return jobSettings[Job(ctx)].temperature
}
