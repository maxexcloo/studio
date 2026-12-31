package conversing

import (
	"context"
	"errors"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store/accounts"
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

// Gist is the brief of a chat so far: what it says, the message it runs to, and whether the person corrected it.
type Gist struct {
	Text      string
	To        int64
	Corrected bool
}

// Summariser writes the brief of a chat that Model answers.
type Summariser struct {
	Texts choosing.Writers
	// Account is whose chat it is. Without one the chat's own model writes, rather than one picked for chores.
	Account accounts.Account
	Model   string
}

// Ahead folds the messages a turn leaves out, from start back to the summary's end, into the
// rolling summary, and returns it with the message it runs to. It runs ahead to
// the user message halfway through what is still sent, so the next turns' trims fall inside it and it is
// written once a stretch rather than every turn.
func (s Summariser) Ahead(ctx context.Context, records []Message, start int, sofar Gist) (Gist, error) {
	var cuts []int
	for i := start; i < len(records); i++ {
		if records[i].Role == "user" && records[i].ID != 0 {
			cuts = append(cuts, i)
		}
	}
	end := cuts[len(cuts)/2]
	// The newest of an overlong stretch matters most.
	reply, err := s.fold(ctx, sofar, newest(told(records[:end], sofar.To), summaryPart))
	return Gist{Text: reply, To: records[end].ID, Corrected: sofar.Corrected}, err
}

// Whole summarises all of a conversation for a new one to carry it on, from the rolling summary where it
// has one. The newest of an overlong conversation matters most.
func (s Summariser) Whole(ctx context.Context, records []Message, sofar Gist) (string, error) {
	for left := newest(told(records, sofar.To), summaryPart*summaryParts); ; {
		part := left
		if len(part) > summaryPart {
			part = strings.ToValidUTF8(part[:summaryPart], "")
		}
		left = left[min(summaryPart, len(left)):]
		reply, err := s.fold(ctx, sofar, part)
		if err != nil || left == "" {
			return reply, err
		}
		sofar.Text = reply
	}
}

// fold writes the brief so far and what was said since as one brief.
func (s Summariser) fold(ctx context.Context, sofar Gist, said string) (string, error) {
	ctx = asking.WithJob(ctx, "summary")
	switch {
	case sofar.Text == "":
	case sofar.Corrected:
		said = "Brief so far, which the person corrected; keep all it says unless they changed it since: " + sofar.Text + "\n\n" + said
	default:
		said = "Brief so far: " + sofar.Text + "\n\n" + said
	}
	model := s.Model
	if s.Account.ID != 0 {
		ctx, model = s.Texts.Chore(ctx, s.Account, s.Model)
	}
	reply, err := s.Texts.Write(ctx, s.Account, model, summaryInstruction, said)
	reply = strings.TrimSpace(reply)
	if err == nil && reply == "" {
		err = errSummary
	}
	return reply, err
}

// told is what was said and called in the messages from the one with ID from, a line each.
func told(records []Message, from int64) string {
	var text strings.Builder
	for _, m := range records {
		if m.ID < from || m.ID == 0 {
			continue
		}
		switch m.Role {
		case "user":
			// Their words matter most, and those too long to be kept whole are told only here.
			text.WriteString("User: " + prompts.MenuText(m.Content, 4000) + "\n")
		case "assistant":
			if m.Content != "" {
				text.WriteString("Assistant: " + prompts.MenuText(m.Content, 1000) + "\n")
			}
			for _, call := range m.Calls {
				text.WriteString("Assistant called " + call.Function.Name + ": " + prompts.MenuText(call.Function.Arguments, 600) + "\n")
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
