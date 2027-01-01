package turn

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"slices"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	"github.com/maxexcloo/studio/internal/plugins/chat/runner"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Run runs a call from the thread again as the person's own turn, with the arguments the form
// gives in place of its own. The new call and its result join the thread through the tool's usual
// checks, the result telling the model the person ran it and what they changed; no reply follows.
func (s *Service) Run(ctx context.Context, a accounts.Account, in wire.RunRequest) (wire.Conversation, error) {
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
	// prior is where the call is, and turned where the person's message it answers is.
	prior, turned, from := 0, 0, 0
	for at, m := range records {
		if m.Role == "user" {
			latest, from = m.Content, at
		}
		if i := slices.IndexFunc(m.Calls, func(k radiance.ChatCall) bool { return k.ID == in.CallID }); i >= 0 {
			call, asked, model, prior, turned = m.Calls[i], latest, c.Model, at, from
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
	// A call for scenes runs the prompts written for them, unless the person wrote another prompt over its own.
	var made string
	if i := slices.IndexFunc(records, func(m wire.Message) bool { return m.ToolCallID == in.CallID }); i >= 0 {
		made = records[i].Content
	}
	given := promptlist.Of(call.Function.Arguments)
	call.Function = promptlist.Whole(call.Function, made)
	args := json.RawMessage(call.Function.Arguments)
	if len(in.Arguments) > 0 {
		args = in.Arguments
		if slices.Equal(promptlist.Of(string(args)), given) {
			args = json.RawMessage(promptlist.Whole(radiance.ChatFunction{Name: name, Arguments: string(args)}, made).Arguments)
		}
	}
	changed, err := calls.Changed(json.RawMessage(call.Function.Arguments), args)
	if err != nil || calls.Unclear(string(args)) {
		return c, assistant.ErrInput
	}
	again := radiance.ChatCall{ID: rand.Text(), Type: "function", Function: radiance.ChatFunction{Name: name, Arguments: string(args)}}
	ready, err := s.start(c.ID)
	if err != nil {
		return c, err
	}
	c, saved, err := s.conversations.StartCall(ctx, a.ID, c, again)
	if err != nil {
		ready(nil)
		return c, err
	}
	conversations.ConversationChanged.Publish(s.Publish, a.ID, c)
	conversations.MessageSaved.Publish(s.Publish, a.ID, wire.ThreadMessage{ConversationID: c.ID, Message: saved[0]})
	work, cancel := context.WithCancelCause(s.Context)
	ready(cancel)
	go func() {
		defer s.wg.Done()
		given := args
		work, written := writer.WithWritings(work, model)
		// Prompts the person wrote over the call's are theirs.
		was := promptlist.Of(call.Function.Arguments)
		for i, prompt := range promptlist.Of(string(given)) {
			if i < len(was) {
				writer.Wrote(work, was[i], prompt, provenance.PromptStep{Step: provenance.StepEdited})
			}
		}
		// The call's prompts were written to the guides the chat was given then, before what its turn made.
		work, err := s.briefing.Guided(work, a.ID, c)
		var guides [][]string
		if err == nil {
			_, guides, err = s.briefing.GenerationModels(work, a.ID, aboutVideo(lines(records[:turned])))
		}
		if err == nil {
			work = generation.WithGuides(work, guides...)
			args, err = s.calls.WithCharacters(work, a.ID, c.ID, name, calls.Tidied(name, args))
		}
		var result any
		ran := int64(0)
		if err == nil {
			result, ran, err = s.runner.Again(work, a, c, runner.Call{ID: again.ID, Name: name, Tool: tool, Given: string(given), Args: args, Asked: asked, Records: records, Prior: prior},
				func(result any) string { return calls.RanByPerson(result, changed) })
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
	}()
	return c, nil
}
