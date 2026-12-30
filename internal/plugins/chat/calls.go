package chat

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/briefing"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// callTool runs one of a turn's tool calls, returning what the model hears: the result, or why the
// tool refused. It fails only when a stop ends the turn. asked is the message the call answers.
func (s *service) callTool(ctx context.Context, a store.Account, c wire.Conversation, asked, name string, tool plugin.Tool, args json.RawMessage) (any, error) {
	started := time.Now()
	if writer.WritingsOf(ctx) == nil {
		ctx, _ = writer.WithWritings(ctx, c.Model)
	}
	ctx = jobrequest.WithAsked(ctx, asked)
	result, err := tool.Call(jobrequest.WithOrigin(ctx, store.Origin{Kind: "chat", Ref: c.ID, Detail: c.Title}, c.ID+":"+c.Turn), a, args)
	slog.Info("Chat tool call", "tool", name, "account", a.ID, "duration", time.Since(started).Round(time.Millisecond), "failed", err != nil, "rule", plugin.Rule(err))
	switch {
	case err == nil:
		return result, nil
	case errors.Is(err, context.Canceled) || errors.Is(err, answering.ErrStopped) || errors.Is(context.Cause(ctx), answering.ErrStopped):
		slog.Info("Chat tool call cancelled", "conversation", c.ID, "tool", name, "error", cmp.Or(context.Cause(ctx), err))
		if ctx.Err() != nil {
			return nil, err
		}
		return map[string]string{"error": "Tool call was stopped"}, nil
	}
	return map[string]string{"error": plugin.ToolRefusal(err)}, nil
}

// runCall runs a call from the thread again as the person's own turn, with the arguments the form
// gives in place of its own. The new call and its result join the thread through the tool's usual
// checks, the result telling the model the person ran it and what they changed; no reply follows.
func (s *service) runCall(ctx context.Context, a store.Account, in wire.RunRequest) (wire.Conversation, error) {
	c, err := s.conversations.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	records, err := s.conversations.Records(ctx, a.ID, c.ID, 0, true)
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
	if !ok || !calls.Rerunnable[name] || !calls.Allowed(name, tool, a) {
		return c, assistant.ErrInput
	}
	args := json.RawMessage(call.Function.Arguments)
	if len(in.Arguments) > 0 {
		args = in.Arguments
	}
	changed, err := calls.Changed(json.RawMessage(call.Function.Arguments), args)
	if err != nil || calls.Unclear(string(args)) {
		return c, assistant.ErrInput
	}
	again := radiance.ChatCall{ID: rand.Text(), Type: "function", Function: radiance.ChatFunction{Name: name, Arguments: string(args)}}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping || s.Context.Err() != nil {
		return c, assistant.ErrStopping
	}
	c, saved, err := s.conversations.StartCall(ctx, a.ID, c, again)
	if err != nil {
		return c, err
	}
	conversations.ConversationChanged.Publish(s.Publish, a.ID, c)
	conversations.MessageSaved.Publish(s.Publish, a.ID, wire.ThreadMessage{ConversationID: c.ID, Message: saved[0]})
	work, cancel := context.WithCancelCause(s.Context)
	s.running[c.ID] = cancel
	s.wg.Go(func() {
		given := args
		work, written := writer.WithWritings(work, model)
		// Prompts the person wrote over the call's are theirs.
		was := writer.GeneratePrompts(call.Function.Arguments)
		for i, prompt := range writer.GeneratePrompts(string(given)) {
			if i < len(was) {
				writer.Wrote(work, was[i], prompt, store.PromptStep{Step: store.StepEdited})
			}
		}
		// The call's prompts were written to the guides the chat is given.
		_, guides, err := s.briefing.GenerationModels(work, a.ID, briefing.AboutVideo(c, records))
		if err == nil {
			work = tools.WithGuides(work, guides...)
			args, err = s.calls.WithCharacters(work, a.ID, c.ID, name, calls.Tidied(name, args))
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
			args = writer.Sharing(args, own.Scenes, asked)
			var earlier []radiance.ChatCall
			for _, m := range records {
				earlier = append(earlier, m.Calls...)
			}
			if own.Scenes > 0 && !own.DryRun {
				b := s.newBatch(jobrequest.WithRequest(work), a, c, batchCall{id: again.ID, tool: tool, args: args, asked: asked,
					before: writer.EarlierPrompts(earlier), repeat: true, rerun: true, tell: func(result any) string { return calls.RanByPerson(result, changed) }})
				result, err = b.run(own.Scenes)
				ran = b.result.ID
			} else if args, err = s.writer.Drafted(work, a, c, args, own.Scenes, writer.PromptCheck{Before: writer.EarlierPrompts(earlier), Repeat: true}); err != nil && work.Err() == nil {
				slog.Warn("Chat could not write a rerun's scenes", "conversation", c.ID, "error", err)
				result, err = map[string]string{"error": err.Error()}, nil
			}
		}
		if err == nil && result == nil {
			result, err = s.runTool(tools.WithTyped(work), a, c, asked, name, tool, args)
		}
		if err == nil {
			err = s.conversations.Save(work, a.ID, c, &saved, wire.Message{ID: ran, Writers: written.Models(string(given)), ChatMessage: radiance.ChatMessage{Role: "tool", ToolCallID: again.ID, Content: calls.RanByPerson(result, changed)}})
		}
		s.mu.Lock()
		delete(s.running, c.ID)
		s.mu.Unlock()
		s.finish(work, a, c, nil, err)
		if err == nil || errors.Is(context.Cause(work), answering.ErrStopped) {
			s.next(a.ID, c.ID, nil)
		}
		cancel(nil)
	})
	return c, nil
}
