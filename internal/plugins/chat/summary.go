package chat

import (
	"context"
	"database/sql"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/radiance"

	"github.com/maxexcloo/studio/internal/prompts"
)

var summaryInstruction = prompts.Lines("Condense this earlier part of a conversation between a person and the Studio assistant into a brief of at most 150 words for carrying it on: what the person asked for and still wants, such as models, shapes, looks and exclusions, what they decided, and what was made. Record a count only when they asked for it to hold from now on; otherwise each count belonged to its own request.",
	prompts.Data("the supplied text"), "Reply with the brief only.")

// earlier introduces the summary of the messages a turn leaves out of its model's context.
const earlier = "\n\nEarlier in this conversation, before the messages you can see: "

// summary is the conversation's rolling summary of messages before the one with ID to, or nothing
// when that message isn't on the branch records follow, as after an earlier message is edited.
func (s *service) summary(ctx context.Context, account int64, id string, records []Message) (string, int64, error) {
	var summary string
	var to int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT summary, summary_to FROM chat_conversations WHERE id=? AND account_id=?`, id, account).Scan(&summary, &to)
	})
	if err != nil || !slices.ContainsFunc(records, func(m Message) bool { return m.ID == to }) {
		return "", 0, err
	}
	return summary, to, nil
}

// summarise folds the messages a turn leaves out, from start back to the summary's end, into the
// rolling summary. It runs ahead to the user message halfway through what is still sent, so the
// next turns' trims fall inside it and it is written once a stretch rather than every turn. A
// failure keeps the summary as it was.
func (s *service) summarise(ctx context.Context, account int64, c Conversation, records []Message, start int, summary string, to int64) (string, int64) {
	ctx = radiance.WithJob(ctx, "summary")
	var cuts []int
	for i := start; i < len(records); i++ {
		if records[i].Role == "user" && records[i].ID != 0 {
			cuts = append(cuts, i)
		}
	}
	end := cuts[len(cuts)/2]
	var text strings.Builder
	if summary != "" {
		text.WriteString("Brief so far: " + summary + "\n\n")
	}
	for _, m := range records[:end] {
		if m.ID < to || m.ID == 0 {
			continue
		}
		switch m.Role {
		case "user":
			text.WriteString("User: " + assistant.MenuText(m.Content, 1000) + "\n")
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
	a, aerr := s.Store.EnabledAccount(ctx, account)
	if aerr == nil {
		ctx, model = s.choreModel(ctx, a, c.Model)
	}
	reply, err := s.Write(ctx, a, model, summaryInstruction, written)
	reply = strings.TrimSpace(reply)
	if err != nil || reply == "" {
		if ctx.Err() == nil {
			slog.Warn("Summarise a chat's earlier messages", "conversation", c.ID, "error", err)
		}
		return summary, to
	}
	to = records[end].ID
	if err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET summary=?, summary_to=? WHERE id=? AND account_id=?`, reply, to, c.ID, account)
		return err
	}); err != nil {
		slog.Warn("Save a chat's summary", "conversation", c.ID, "error", err)
	}
	return reply, to
}
