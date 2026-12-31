package writer

import (
	"context"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

var summaryInstruction = prompts.Lines("Condense this earlier part of a conversation between a person and the Studio assistant into a brief of at most 150 words for carrying it on: what the person asked for and still wants, such as models, shapes, looks and exclusions, what they decided, and what was made. Record a count only when they asked for it to hold from now on; otherwise each count belonged to its own request.",
	prompts.Data("the supplied text"), "Reply with the brief only.")

// Summary folds the messages a turn leaves out, from start back to the summary's end, into the
// rolling summary, and returns it with the message it runs to, or false for a failure. It runs ahead to
// the user message halfway through what is still sent, so the next turns' trims fall inside it and it is
// written once a stretch rather than every turn.
func (s *Service) Summary(ctx context.Context, account int64, c wire.Conversation, records []wire.Message, start int, sofar wire.Summary) (string, int64, bool) {
	ctx = asking.WithJob(ctx, "summary")
	var cuts []int
	for i := start; i < len(records); i++ {
		if records[i].Role == "user" && records[i].ID != 0 {
			cuts = append(cuts, i)
		}
	}
	end := cuts[len(cuts)/2]
	var text strings.Builder
	switch {
	case sofar.Text == "":
	case sofar.Corrected:
		text.WriteString("Brief so far, which the person corrected; keep all it says unless they changed it since: " + sofar.Text + "\n\n")
	default:
		text.WriteString("Brief so far: " + sofar.Text + "\n\n")
	}
	for _, m := range records[:end] {
		if m.ID < sofar.To || m.ID == 0 {
			continue
		}
		switch m.Role {
		case "user":
			// Their words matter most, and those too long to be kept whole are told only here.
			text.WriteString("User: " + assistant.MenuText(m.Content, 4000) + "\n")
		case "assistant":
			if m.Content != "" {
				text.WriteString("Assistant: " + assistant.MenuText(m.Content, 1000) + "\n")
			}
			for _, call := range m.Calls {
				text.WriteString("Assistant called " + call.Function.Name + ": " + assistant.MenuText(call.Function.Arguments, 600) + "\n")
			}
		}
	}
	// The newest of an overlong stretch matters most.
	written := text.String()
	if len(written) > 30000 {
		written = strings.ToValidUTF8(written[len(written)-30000:], "")
	}
	model := c.Model
	a, aerr := s.Store.Accounts.EnabledAccount(ctx, account)
	if aerr == nil {
		ctx, model = s.choreModel(ctx, a, c.Model)
	}
	reply, err := s.Write(ctx, a, model, summaryInstruction, written)
	reply = strings.TrimSpace(reply)
	if err != nil || reply == "" {
		if ctx.Err() == nil {
			slog.Warn("Summarise a chat's earlier messages", "conversation", c.ID, "error", err)
		}
		return "", 0, false
	}
	return reply, records[end].ID, true
}
