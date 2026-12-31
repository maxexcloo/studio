package writer

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
)

var summaryInstruction = prompts.Lines("Condense this earlier part of a conversation between a person and the Studio assistant into a brief of at most 150 words for carrying it on: what the person asked for and still wants, such as models, shapes, looks and exclusions, what they decided, and what was made. Record a count only when they asked for it to hold from now on; otherwise each count belonged to its own request.",
	prompts.Data("the supplied text"), "Reply with the brief only.")

const (
	// summaryPart is how much of a conversation one brief is written from, in bytes, and summaryParts how
	// many briefs, each from the last, a whole conversation takes at most.
	summaryPart  = 30000
	summaryParts = 4
)

var errSummary = errors.New("The text model wrote no summary. Try again")

// Summary folds the messages a turn leaves out, from start back to the summary's end, into the
// rolling summary, and returns it with the message it runs to, or false for a failure. It runs ahead to
// the user message halfway through what is still sent, so the next turns' trims fall inside it and it is
// written once a stretch rather than every turn.
func (s *Service) Summary(ctx context.Context, account int64, c wire.Conversation, records []wire.Message, start int, sofar wire.Summary) (string, int64, bool) {
	var cuts []int
	for i := start; i < len(records); i++ {
		if records[i].Role == "user" && records[i].ID != 0 {
			cuts = append(cuts, i)
		}
	}
	end := cuts[len(cuts)/2]
	// The newest of an overlong stretch matters most.
	reply, err := s.fold(ctx, account, c, sofar, newest(told(records[:end], sofar.To), summaryPart))
	if err != nil {
		if ctx.Err() == nil {
			slog.Warn("Summarise a chat's earlier messages", "conversation", c.ID, "error", err)
		}
		return "", 0, false
	}
	return reply, records[end].ID, true
}

// Whole summarises all of a conversation for a new one to carry it on, from the rolling summary where it
// has one. The newest of an overlong conversation matters most.
func (s *Service) Whole(ctx context.Context, account int64, c wire.Conversation, records []wire.Message, sofar wire.Summary) (string, error) {
	for left := newest(told(records, sofar.To), summaryPart*summaryParts); ; {
		part := left
		if len(part) > summaryPart {
			part = strings.ToValidUTF8(part[:summaryPart], "")
		}
		left = left[min(summaryPart, len(left)):]
		reply, err := s.fold(ctx, account, c, sofar, part)
		if err != nil || left == "" {
			return reply, err
		}
		sofar.Text = reply
	}
}

// fold writes the brief so far and what was said since as one brief.
func (s *Service) fold(ctx context.Context, account int64, c wire.Conversation, sofar wire.Summary, said string) (string, error) {
	ctx = asking.WithJob(ctx, "summary")
	switch {
	case sofar.Text == "":
	case sofar.Corrected:
		said = "Brief so far, which the person corrected; keep all it says unless they changed it since: " + sofar.Text + "\n\n" + said
	default:
		said = "Brief so far: " + sofar.Text + "\n\n" + said
	}
	model := c.Model
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err == nil {
		ctx, model = s.Texts().Chore(ctx, a, c.Model)
	}
	reply, err := s.Texts().Write(ctx, a, model, summaryInstruction, said)
	reply = strings.TrimSpace(reply)
	if err == nil && reply == "" {
		err = errSummary
	}
	return reply, err
}

// told is what was said and called in the messages from the one with ID from, a line each.
func told(records []wire.Message, from int64) string {
	var text strings.Builder
	for _, m := range records {
		if m.ID < from || m.ID == 0 {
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
	return text.String()
}

// newest is the end of text, of at most size bytes.
func newest(text string, size int) string {
	if len(text) <= size {
		return text
	}
	return strings.ToValidUTF8(text[len(text)-size:], "")
}
