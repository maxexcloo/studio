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

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// rerunnable are the tools that queue work, whose calls a person may run again from their card.
var rerunnable = map[string]bool{"animate": true, "edit": true, "generate": true, "more_like_this": true, "reuse": true}

// callTool runs one of a turn's tool calls, returning what the model hears: the result, or why the
// tool refused. It fails only when a stop ends the turn. asked is the message the call answers.
func (s *service) callTool(ctx context.Context, a store.Account, c Conversation, asked, name string, tool plugin.Tool, args json.RawMessage) (any, error) {
	started := time.Now()
	if ctx.Value(writingsKey{}) == nil {
		ctx, _ = withWritings(ctx, c.Model)
	}
	ctx = queue.WithAsked(ctx, asked)
	result, err := tool.Call(queue.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: c.ID, Detail: c.Title}, c.ID+":"+c.Turn), a, args)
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
	var asked, latest, model string
	for _, m := range records {
		if m.Role == "user" {
			latest = m.Content
		}
		if i := slices.IndexFunc(m.Calls, func(k radiance.ChatCall) bool { return k.ID == in.CallID }); i >= 0 {
			call, asked, model = m.Calls[i], latest, c.Model
			if m.Stats != nil {
				model = m.Stats.Model
			}
		}
	}
	name := call.Function.Name
	tool, ok := s.Tools[name]
	if !ok || !rerunnable[name] || !allowedTool(name, tool, a) {
		return c, assistant.ErrInput
	}
	args := json.RawMessage(call.Function.Arguments)
	if len(in.Arguments) > 0 {
		args = in.Arguments
	}
	changed, err := changedArguments(json.RawMessage(call.Function.Arguments), args)
	if err != nil || unclear(string(args)) {
		return c, assistant.ErrInput
	}
	again := radiance.ChatCall{ID: rand.Text(), Type: "function", Function: radiance.ChatFunction{Name: name, Arguments: string(args)}}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return c, assistant.ErrStopping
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
		given := args
		work, written := withWritings(work, model)
		// Prompts the person wrote over the call's are theirs.
		was := generatePrompts(call.Function.Arguments)
		for i, prompt := range generatePrompts(string(given)) {
			if i < len(was) {
				wrote(work, was[i], prompt, store.PromptStep{Step: store.StepEdited})
			}
		}
		// The call's prompts were written to the guides the chat is given.
		_, guides, err := s.generationModels(work, a.ID, aboutVideo(c, records))
		if err == nil {
			work = tools.WithGuides(work, guides...)
			args, err = s.withCharacters(work, a.ID, c.ID, name, assistantArguments(name, args))
		}
		var result any
		ran := int64(0)
		// A call its words refuse goes as it is to the tool, which says so.
		if err == nil && name == "generate" && !safety.Refused(asked, string(args)) {
			// The person asked for this run, so a prompt they ran before stays as it is.
			var own struct {
				Scenes int
				DryRun bool `json:"dry_run"`
			}
			_ = json.Unmarshal(given, &own)
			args = sharing(args, own.Scenes, asked)
			var earlier []radiance.ChatCall
			for _, m := range records {
				earlier = append(earlier, m.Calls...)
			}
			if own.Scenes > 0 && !own.DryRun {
				b := s.newBatch(queue.WithRequest(work), a, c, batchCall{id: again.ID, tool: tool, args: args, asked: asked,
					before: earlierPrompts(earlier), repeat: true, rerun: true, tell: func(result any) string { return ranByPerson(result, changed) }})
				result, err = b.run(own.Scenes)
				ran = b.result.ID
			} else if args, err = s.drafted(work, a, c, args, own.Scenes, promptCheck{before: earlierPrompts(earlier), repeat: true}); err != nil && work.Err() == nil {
				slog.Warn("Chat could not write a rerun's scenes", "conversation", c.ID, "error", err)
				result, err = map[string]string{"error": err.Error()}, nil
			}
		}
		if err == nil && result == nil {
			result, err = s.runTool(tools.WithTyped(work), a, c, asked, name, tool, args)
		}
		if err == nil {
			err = s.save(work, a.ID, c, &saved, Message{ID: ran, Writers: written.models(name, string(given)), ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: again.ID, Content: ranByPerson(result, changed)}})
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
		return nil, assistant.ErrInput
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
