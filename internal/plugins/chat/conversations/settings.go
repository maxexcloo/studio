package conversations

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// FirstAsked is the message that opened a conversation Studio may still title, or sql.ErrNoRows.
func (s *Service) FirstAsked(ctx context.Context, account int64, id string) (first string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT m.content FROM chat_conversations c JOIN chat_messages m ON m.conversation_id = c.id
			WHERE c.id = ? AND c.account_id = ? AND c.title_auto AND m.role = 'user' ORDER BY m.id LIMIT 1`, id, account).Scan(&first)
	})
	return first, err
}

// SetTitle gives a conversation the title Studio wrote, sql.ErrNoRows where someone has named it.
func (s *Service) SetTitle(ctx context.Context, account int64, id, title string) (titled wire.Conversation, err error) {
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		titled, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET title = ?, title_auto = 0
			WHERE id = ? AND account_id = ? AND title_auto RETURNING `+fields, title, id, account))
		if err != nil {
			return err
		}
		return retitle(ctx, tx, account, id, title)
	})
	return titled, err
}

// retitle gives a conversation's results and work its new title, which Runs' headings show.
func retitle(ctx context.Context, tx *sql.Tx, account int64, id, title string) error {
	if err := items.Retitle(ctx, tx, account, "chat", id, title); err != nil {
		return err
	}
	return jobs.Retitle(ctx, tx, account, "chat", id, title)
}

// SetNext offers messages under a chat's newest reply, sql.ErrNoRows where a turn began meanwhile, which
// keeps none.
func (s *Service) SetNext(ctx context.Context, account int64, c wire.Conversation, next []string) (updated wire.Conversation, err error) {
	raw, _ := json.Marshal(next)
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		updated, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET next=? WHERE id=? AND account_id=? AND turn=? AND status<>'running' RETURNING `+fields,
			string(raw), c.ID, account, c.Turn))
		return err
	})
	return updated, err
}

// SetInstructions saves a chat's standing instructions and shows them.
func (s *Service) SetInstructions(ctx context.Context, account int64, id, instructions string) error {
	var c wire.Conversation
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET instructions=? WHERE id=? AND account_id=? RETURNING `+fields,
			instructions, id, account))
		return err
	}); err != nil {
		return err
	}
	s.Changed(account, c)
	return nil
}

// SetEnhance changes what in names of a chat's Enhance, shows it and returns the chat as it then is.
func (s *Service) SetEnhance(ctx context.Context, account int64, id string, in wire.ConversationSettings) (c wire.Conversation, err error) {
	if err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET enhance=coalesce(?,enhance),
			enhance_add_ons=CASE WHEN ? THEN NULL ELSE coalesce(?,enhance_add_ons) END WHERE id=? AND account_id=? RETURNING `+fields,
			in.Enhance, in.EnhanceDefault, wire.ListJSON(in.EnhanceAddOns), id, account))
		return err
	}); err != nil {
		return c, err
	}
	return s.Changed(account, c), nil
}

// ChangeCharacters replaces the characters a chat keeps and shows them.
func (s *Service) ChangeCharacters(ctx context.Context, account int64, id string, ids []int64) error {
	var c wire.Conversation
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := setCharacters(ctx, tx, account, id, ids); err != nil {
			return err
		}
		var err error
		c, err = scan(tx.QueryRowContext(ctx, "SELECT "+fields+" FROM chat_conversations WHERE id=? AND account_id=?", id, account))
		return err
	}); err != nil {
		return err
	}
	s.Changed(account, c)
	return nil
}

// setUp sets a chat up as a preset does.
func setUp(ctx context.Context, tx *sql.Tx, conversation string, p settings.ChatPreset) error {
	servers, err := json.Marshal(append([]string{}, p.Servers...))
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE chat_conversations SET model=?,thinking=?,instructions=?,variety=?,servers=?,enhance=?,enhance_add_ons=?,temperature=?,top_p=?,fallback_model=?,room_left=-1 WHERE id=?`,
		p.Model, p.Thinking, strings.TrimSpace(p.Instructions), p.Variety, string(servers), p.Enhance, wire.ListJSON(p.EnhanceAddOns), p.Temperature, p.TopP, p.FallbackModel, conversation)
	return err
}

// setCharacters replaces the characters a conversation keeps with those of the account's ids name.
func setCharacters(ctx context.Context, tx *sql.Tx, account int64, conversation string, ids []int64) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM chat_characters WHERE conversation_id=?", conversation); err != nil {
		return err
	}
	for _, id := range ids {
		added, err := tx.ExecContext(ctx, `INSERT INTO chat_characters(conversation_id,character_id)
			SELECT v.id,c.id FROM chat_conversations v JOIN characters c ON c.account_id=v.account_id WHERE v.account_id=? AND v.id=? AND c.id=?`,
			account, conversation, id)
		if err != nil {
			return err
		}
		if n, err := added.RowsAffected(); err != nil || n != 1 {
			return assistant.ErrInput
		}
	}
	return nil
}

// Kept are the characters a conversation keeps, as they are saved now, in the order picked.
func (s *Service) Kept(ctx context.Context, account int64, id string) ([]characters.Character, error) {
	c, err := s.Lookup(ctx, account, id)
	if err != nil {
		return nil, err
	}
	return s.keptIn(ctx, account, c)
}

func (s *Service) keptIn(ctx context.Context, account int64, c wire.Conversation) ([]characters.Character, error) {
	if len(c.Characters) == 0 {
		return nil, nil
	}
	saved, err := s.Store.Characters.All(ctx, account)
	if err != nil {
		return nil, err
	}
	var out []characters.Character
	for _, id := range c.Characters {
		if at := slices.IndexFunc(saved, func(c characters.Character) bool { return c.ID == id }); at >= 0 {
			out = append(out, saved[at])
		}
	}
	return out, nil
}

// Summary is the conversation's rolling summary of messages before the one with ID to, or nothing
// when that message isn't on the branch records follow, as after an earlier message is edited.
func (s *Service) Summary(ctx context.Context, account int64, id string, records []wire.Message) (wire.Summary, error) {
	var sum wire.Summary
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT summary, summary_to, summary_corrected FROM chat_conversations WHERE id=? AND account_id=?`, id, account).Scan(&sum.Text, &sum.To, &sum.Corrected)
	})
	if err != nil || !slices.ContainsFunc(records, func(m wire.Message) bool { return m.ID == sum.To }) {
		return wire.Summary{}, err
	}
	return sum, nil
}

// SetSummary saves a conversation's rolling summary and shows it.
func (s *Service) SetSummary(ctx context.Context, account int64, id string, sum wire.Summary) error {
	var c wire.Conversation
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET summary=?, summary_to=?, summary_corrected=? WHERE id=? AND account_id=? RETURNING `+fields,
			sum.Text, sum.To, sum.Corrected, id, account))
		return err
	}); err != nil {
		return err
	}
	c.Summary, c.SummaryTo = sum.Text, sum.To
	s.Changed(account, c)
	return nil
}
