package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// rerunnable are the tools that queue work, whose calls a person may run again from their card.
var rerunnable = map[string]bool{"animate": true, "edit": true, "generate": true, "more_like_this": true, "reuse": true}

// callTool runs one of a turn's tool calls, returning what the model hears: the result, or why the
// tool refused. It fails only when a stop ends the turn.
func (s *service) callTool(ctx context.Context, a store.Account, c Conversation, name string, tool plugin.Tool, args json.RawMessage) (any, error) {
	started := time.Now()
	asked, err := s.asked(ctx, a.ID, c)
	if err != nil {
		return nil, err
	}
	ctx = queue.WithAsked(ctx, asked...)
	calling := queue.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: c.ID, Detail: c.Title}, c.ID+":"+c.Turn)
	result, err := tool.Call(calling, a, args)
	if s.Queue != nil {
		s.Queue.Refused(calling, err)
	}
	slog.Info("Chat tool call", "tool", name, "account", a.ID, "duration", time.Since(started).Round(time.Millisecond), "failed", err != nil, "rule", plugin.Rule(err))
	switch {
	case err == nil:
		return result, nil
	case errors.Is(err, context.Canceled) || errors.Is(err, errStopped) || errors.Is(context.Cause(ctx), errStopped):
		slog.Info("Chat tool call cancelled", "conversation", c.ID, "tool", name, "error", cmp.Or(context.Cause(ctx), err))
		if ctx.Err() != nil {
			return nil, err
		}
		return map[string]string{"error": "Tool call was stopped"}, nil
	}
	return map[string]string{"error": plugin.ToolRefusal(err)}, nil
}

// asked is what a chat's work is asked for with: what its model is told beside the conversation, and
// the person's messages.
func (s *service) asked(ctx context.Context, account int64, c Conversation) ([]string, error) {
	records, err := s.records(ctx, account, c.ID, 0, true)
	if err != nil {
		return nil, err
	}
	asked, err := s.told(ctx, account, c)
	if err != nil {
		return nil, err
	}
	for _, m := range records {
		if m.Role == "user" {
			asked = append(asked, m.Content)
		}
	}
	return asked, nil
}

// told is what a chat's model is told beside the conversation: its instructions and characters, its
// project's brief but not what that rules out, the person's memory, and what they like while Taste
// steers Chats.
func (s *service) told(ctx context.Context, account int64, c Conversation) ([]string, error) {
	prefs, err := s.Store.Preferences(ctx, account)
	if err != nil {
		return nil, err
	}
	told := []string{c.Instructions}
	if prefs.ChatMemory != nil {
		told = append(told, *prefs.ChatMemory)
	}
	if s.Enabled("dream") && s.Dream != nil {
		brief, err := s.Dream.Brief(ctx, account, c.ID)
		if err != nil {
			return nil, err
		}
		for line := range strings.Lines(brief) {
			if !strings.HasPrefix(line, "Avoid: ") {
				told = append(told, line)
			}
		}
	}
	characters, err := s.kept(ctx, account, c.ID)
	if err != nil {
		return nil, err
	}
	if len(characters) > 0 {
		told = append(told, described(characters))
	}
	if s.Enabled("taste") && s.Taste != nil && s.Taste.Steering != nil {
		steering, err := s.Taste.Steering(ctx, account, "chats")
		if err != nil {
			return nil, err
		}
		told = append(told, steering.Liked()...)
	}
	return told, nil
}

type runRequest struct {
	conversationPath
	CallID    string          `json:"-" path:"callId"`
	Arguments json.RawMessage `json:"arguments,omitempty"`
}

// runCall runs a call from the thread again as the person's own turn, with the arguments the form
// gives in place of its own. The new call and its result join the thread through the tool's usual
// checks, the result telling the model the person ran it and what they changed; no reply follows.
func (s *service) runCall(ctx context.Context, a store.Account, in runRequest) (Conversation, error) {
	c, err := s.lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	records, err := s.records(ctx, a.ID, c.ID, 0, true)
	if err != nil {
		return c, err
	}
	var call radiance.ChatCall
	for _, m := range records {
		if i := slices.IndexFunc(m.Calls, func(k radiance.ChatCall) bool { return k.ID == in.CallID }); i >= 0 {
			call = m.Calls[i]
		}
	}
	name := call.Function.Name
	tool, ok := s.Tools[name]
	if !ok || !rerunnable[name] || !allowedTool(name, tool, a) {
		return c, errInput
	}
	args := json.RawMessage(call.Function.Arguments)
	if len(in.Arguments) > 0 {
		args = in.Arguments
	}
	changed, err := changedArguments(json.RawMessage(call.Function.Arguments), args)
	if err != nil || unclear(string(args)) {
		return c, errInput
	}
	again := radiance.ChatCall{ID: rand.Text(), Type: "function", Function: radiance.ChatFunction{Name: name, Arguments: string(args)}}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return c, errStopping
	}
	var saved []Message
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		c, err = scan(tx.QueryRowContext(ctx, `UPDATE chat_conversations SET status='running',turn=?,error='',next='[]',updated_at=?
			WHERE id=? AND account_id=? AND status<>'running' RETURNING `+fields, rand.Text(), time.Now().UnixMilli(), c.ID, a.ID))
		if errors.Is(err, sql.ErrNoRows) {
			return errRunning
		}
		if err == nil {
			saved, err = appendMessages(ctx, tx, c, Message{ChatMessage: radiance.ChatMessage{Role: "assistant", Calls: []radiance.ChatCall{again}}})
		}
		return err
	})
	if err != nil {
		return c, err
	}
	conversationChanged.Publish(s.Publish, a.ID, c)
	messageSaved.Publish(s.Publish, a.ID, threadMessage{c.ID, saved[0]})
	work, cancel := context.WithCancelCause(s.Context)
	s.running[c.ID] = cancel
	s.wg.Go(func() {
		args, err := s.withCharacters(work, a.ID, c.ID, name, assistantArguments(name, args))
		var result any
		if err == nil {
			result, err = s.callTool(work, a, c, name, tool, args)
		}
		if err == nil {
			err = s.save(work, a.ID, c, &saved, Message{ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: again.ID, Content: ranByPerson(result, changed)}})
		}
		s.mu.Lock()
		delete(s.running, c.ID)
		s.mu.Unlock()
		s.finish(work, a, c, nil, err)
		if err == nil || errors.Is(context.Cause(work), errStopped) {
			s.next(a.ID, c.ID, nil)
		}
		cancel(nil)
	})
	return c, nil
}

// changedArguments names, A–Z, the arguments of a call that differ from its earlier ones, which
// must be a JSON object.
func changedArguments(before, after json.RawMessage) ([]string, error) {
	var was, now map[string]any
	if err := json.Unmarshal(after, &now); err != nil || now == nil {
		return nil, errInput
	}
	_ = json.Unmarshal(before, &was)
	var changed []string
	for key, value := range now {
		if !reflect.DeepEqual(was[key], value) {
			changed = append(changed, key)
		}
	}
	for key := range was {
		if _, kept := now[key]; !kept {
			changed = append(changed, key)
		}
	}
	slices.Sort(changed)
	return changed, nil
}

// ranByPerson is a rerun's result as the model reads it, telling it the person ran the call.
func ranByPerson(result any, changed []string) string {
	note := "The person ran this call again themselves from its card in the chat."
	if len(changed) > 0 {
		note = "The person ran this call again themselves from its card in the chat, changing " + strings.Join(changed, ", ") + "."
	}
	raw, _ := json.Marshal(result)
	var fields map[string]any
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		fields = map[string]any{"result": json.RawMessage(raw)}
	}
	fields["person"] = note
	out, _ := json.Marshal(fields)
	return string(out)
}
