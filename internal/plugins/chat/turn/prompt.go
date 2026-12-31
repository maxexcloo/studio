package turn

import (
	"cmp"
	"context"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// assemble reads the thread and all that steers its reply, and returns the ctx its rounds run with.
func (t *turnState) assemble(ctx context.Context) (context.Context, error) {
	s, err := t.s, error(nil)
	t.records, err = s.conversations.Records(ctx, t.account, t.c.ID, 0, true)
	if err != nil {
		return ctx, err
	}
	t.asked, err = withhold(t.records)
	if err != nil {
		return ctx, err
	}
	zone := ""
	for _, m := range t.records {
		zone = cmp.Or(m.TimeZone, zone)
	}
	ctx = plugin.WithZone(ctx, zone)
	if ctx, err = t.compose(ctx); err != nil {
		return ctx, err
	}
	t.said = briefing.Said{}
	for i, m := range t.records {
		if m.Role == "user" && m.Content != refusedMessage {
			t.said[m.ID] = m.Content
		}
		if t.model.Capabilities.ImageInput {
			if t.records[i].ChatMessage.Images, err = s.ImageURLs(ctx, t.account, m.Images); err != nil {
				return ctx, err
			}
		}
		if err = s.files.AddTo(ctx, t.account, &t.records[i], t.model.Capabilities.Documents); err != nil {
			return ctx, err
		}
	}
	t.summary, err = s.conversations.Summary(ctx, t.account, t.c.ID, t.records)
	if err != nil {
		return ctx, err
	}
	if t.model.State != "resident" && !modelnames.IsCloud(t.c.Model) {
		t.opening = answering.LoadingLine(s.Texts().Name(ctx, t.c.Model))
	}
	// A resumed turn may already have run tools since the last user message; don't nudge it to run them again.
	for i := len(t.records) - 1; i >= 0 && t.records[i].Role != "user"; i-- {
		if len(t.records[i].Calls) > 0 {
			t.called = true
			break
		}
	}
	if last := len(t.records) - 1; last >= 0 && t.records[last].Role == "assistant" && len(t.records[last].Calls) == 0 && strings.TrimSpace(t.records[last].Content) != "" {
		t.records = append(t.records, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: briefing.ContinueNudge}})
	}
	for _, m := range t.records {
		for _, call := range m.Calls {
			t.found = calls.Discovered(t.found, call.Function.Name)
		}
	}
	return ctx, nil
}

// compose briefs the turn on the chat as it is set now, and returns the ctx its rounds run with.
func (t *turnState) compose(ctx context.Context) (context.Context, error) {
	characters, err := t.s.conversations.Kept(ctx, t.account, t.c.ID)
	if err != nil {
		return ctx, err
	}
	ctx, t.Brief, err = t.s.briefing.Compose(ctx, t.account, t.c, t.model, t.records, characters)
	return ctx, err
}

// join adds the messages sent into the turn since its last step.
func (t *turnState) join(ctx context.Context) error {
	s := t.s
	steered, err := s.conversations.Steered(ctx, t.account, t.c)
	if err != nil {
		return err
	}
	for _, m := range steered {
		if t.asked = m.Content; safety.Refused(t.asked) {
			return safety.ErrRefused
		}
		t.said[m.ID] = m.Content
		if t.model.Capabilities.ImageInput {
			if m.ChatMessage.Images, err = s.ImageURLs(ctx, t.account, m.Images); err != nil {
				return err
			}
		}
		if err = s.files.AddTo(ctx, t.account, &m, t.model.Capabilities.Documents); err != nil {
			return err
		}
		t.records = append(t.records, m)
	}
	return nil
}

// turnStep is what one round offers the account's model, and the thread as each level sends it.
type turnStep struct {
	a accounts.Account
	calls.Offer
	trimmed [briefing.Levels][]radiance.ChatMessage
}

// offer picks the tools a round offers the account's model, none without tools.
func (t *turnState) offer(a accounts.Account, withTools bool) turnStep {
	s := t.s
	step := turnStep{a: a, Offer: s.calls.Offer(a, t.model.Capabilities, withTools, t.Outside, t.found, t.TasteOn)}
	for level := range briefing.Levels {
		step.trimmed[level] = briefing.Trim(t.records, level, func(name string) bool { return calls.Rerunnable[name] }, func(name string) bool { return s.Tools[name].Mutates || t.Outside[name].Mutates })
	}
	return step
}

// prompt is what a round sends the model of the thread, cut as cut says.
func (t *turnState) prompt(step turnStep, cut briefing.Cut) []radiance.ChatMessage {
	// About four characters make a token, so the person's earlier words take at most a quarter of the
	// room, and what the chat made an eighth.
	return t.Messages(briefing.Thread{Records: t.records, Trimmed: step.trimmed[cut.Level], Level: cut.Level, Summary: t.summary.Text, Said: t.said, Room: briefing.ContextRoom(t.limit),
		Deferred: step.DeferredBuiltins, Last: t.model.Capabilities.Tools && len(step.Offered) == 0}, cut.Start)
}

// fitted is what a round sends: what fits the model's context, from the newest messages back.
func (t *turnState) fitted(ctx context.Context, step turnStep, round int, held time.Time) ([]radiance.ChatMessage, error) {
	s := t.s
	whole, cloud := briefing.Cut{}, modelnames.IsCloud(t.c.Model)
	cut := whole
	// A thread that went whole last round goes whole again unless what the turn has added may be too
	// much, which a local model's own count would take a request to say.
	again := round > 0 && t.counted && t.cut == whole && !cloud && t.limit > 0
	if again {
		est, err := briefing.EstimateTokens(t.prompt(step, whole), step.Offered)
		if again = err == nil && est*3/2 <= briefing.ContextRoom(t.limit); again {
			t.left = min(t.left, briefing.Left(est, t.limit))
		}
	}
	if !again {
		var err error
		// Counted first, the whole thread says how much room the chat has left. One refused has none.
		cuts := briefing.Cuts(t.records)
		t.left = -1
		cut, err = briefing.Fit(cuts, t.limit, func(cut briefing.Cut) (tokens int, err error) {
			if cloud {
				tokens, err = briefing.EstimateTokens(t.prompt(step, cut), step.Offered)
			} else {
				tokens, err = s.answering.InputTokens(ctx, t.account, t.c, t.opening, held, t.prompt(step, cut), step.Offered)
			}
			if cut == cuts[0] {
				if t.left = 0; err == nil {
					t.left = briefing.Left(tokens, t.limit)
				}
			}
			return tokens, err
		})
		if err != nil {
			s.conversations.Wait(t.account, t.c.ID, "")
			return nil, err
		}
		t.cut, t.counted = cut, true
	}
	start := cut.Start
	// Messages left out for the first time are summarised, once a turn, so the model keeps their gist.
	if start > 0 && t.records[start].ID > t.summary.To && !t.summarised {
		t.summarised = true
		s.conversations.Wait(t.account, t.c.ID, "Summarising earlier messages")
		t.summary = s.summarise(ctx, t.account, t.c, t.records, start, t.summary)
		s.conversations.Wait(t.account, t.c.ID, "")
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	if from := t.records[start].ID; from != t.contextFrom || t.left != t.marked {
		t.contextFrom, t.marked = from, t.left
		s.conversations.MarkContext(ctx, t.account, t.c.ID, from, t.left)
	}
	return t.prompt(step, cut), nil
}

// refusedMessage stands for a message of the person's that Studio refused.
const refusedMessage = "(Studio refused this message.)"

// withhold is the person's latest message, or safety.ErrRefused when Studio refuses it; earlier
// ones it refused are kept from the model.
func withhold(records []wire.Message) (asked string, err error) {
	refused := false
	for i, m := range records {
		if m.Role != "user" {
			continue
		}
		if asked, refused = m.Content, safety.Refused(m.Content); refused {
			records[i].Content = refusedMessage
		}
	}
	if refused {
		return "", safety.ErrRefused
	}
	return asked, nil
}
