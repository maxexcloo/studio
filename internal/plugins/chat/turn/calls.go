package turn

import (
	"context"
	"encoding/base64"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
)

// runCalls runs the calls of a round's reply in order, saving each result, and returns the images they
// gave the model and whether one waits for the person's answer.
func (t *turnState) runCalls(ctx context.Context, step turnStep, out roundReply) (seen []string, asking bool, err error) {
	s := t.s
	// The reply and each tool result are saved as they come, so a restart resumes after the
	// calls that finished rather than making their work again.
	prior := len(t.records)
	whole := wire.Message{ChatMessage: out.reply, Stats: out.stats}
	if t.early != nil {
		err = t.early.SaveReply(ctx, &t.records, whole)
	} else {
		err = s.conversations.Save(ctx, t.account, t.c, &t.records, whole)
	}
	if err != nil {
		return nil, false, err
	}
	// Images a tool returned follow its results as a message the model sees but chat doesn't keep.
	for i, call := range out.reply.Calls {
		a, err := s.Store.Accounts.EnabledAccount(ctx, t.account)
		if err != nil {
			return nil, false, err
		}
		name := call.Function.Name
		result := any(map[string]string{"error": "This tool is unavailable"})
		// A batch saves its result as its prompts queue, which the whole one then replaces.
		saved, written := int64(0), (*writer.Writings)(nil)
		if t.early != nil && i == 0 && t.early.Complete(call.Function.Arguments) {
			if result, err = t.early.Finish(nil); err != nil {
				return nil, false, err
			}
			saved, written = t.early.Saved(), t.early.Written()
		} else if calls.Unclear(call.Function.Arguments) {
			result = map[string]string{"error": "These arguments are not one JSON object naming each argument once"}
		} else if answer, waits, own, err := s.calls.Answer(ctx, t.account, &t.c, name, call.Function.Arguments, step.Searchable, &t.found); err != nil {
			return nil, false, err
		} else if own {
			result, asking = answer, asking || waits
			// Calls after one that changed the chat's Enhance keep to it.
			if ctx, err = s.briefing.Guided(ctx, t.account, t.c); err != nil {
				return nil, false, err
			}
		} else if _, theirs := t.Outside[name]; (theirs && step.Usable[name].Mutates || calls.Asks(step.Usable[name], call.Function.Arguments)) &&
			!s.conversations.UseAllowance(ctx, t.account, t.c.ID, calls.Allowance(name, call.Function.Arguments)) {
			result, asking = calls.HeldResult, true
		} else if tool, ok := step.Usable[name]; ok && calls.Allowed(name, tool, a) {
			args, err := s.calls.WithCharacters(ctx, t.account, t.c.ID, name, calls.Tidied(name, json.RawMessage(call.Function.Arguments)))
			if err != nil {
				return nil, false, err
			}
			ctx, wrote := writer.WithWritings(ctx, t.c.Model)
			if calls.Rerunnable[name] {
				written = wrote
			}
			if result, saved, err = s.runner.Run(ctx, a, t.c, runner.Call{ID: call.ID, Name: name, Tool: tool, Given: call.Function.Arguments, Args: args,
				Asked: t.asked, Records: t.records, Prior: prior, Earlier: out.reply.Calls[:i]}); err != nil {
				return nil, false, err
			}
		}
		if images, ok := result.(plugin.Images); ok {
			result = images.Value
			// An outside tool may return pictures to a model that can't read them.
			for _, image := range images.Images {
				if t.model.Capabilities.ImageInput {
					seen = append(seen, "data:"+image.MIME+";base64,"+base64.StdEncoding.EncodeToString(image.Data))
				}
			}
		}
		raw, err := json.Marshal(result)
		if err != nil {
			return nil, false, err
		}
		if err = s.conversations.Save(ctx, t.account, t.c, &t.records, wire.Message{ID: saved, Role: "tool", ToolCallID: call.ID, Content: string(raw), Writers: written.Models(call.Function.Arguments)}); err != nil {
			return nil, false, err
		}
	}
	return seen, asking, nil
}
