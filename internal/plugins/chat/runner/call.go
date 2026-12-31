package runner

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/answering"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/tools"
)

// Call is a call to run once all of it is there.
type Call struct {
	ID, Name string
	Tool     plugin.Tool
	// Given are the arguments as the model or person gave them, and Args those ready for the tool.
	Given string
	Args  json.RawMessage
	// Asked is the message the call answers, which safety reads.
	Asked string
	// Records are the thread's messages. The first Prior of them came before it, or before the call it runs
	// again. For a call of a reply, Earlier are the calls it made before this one.
	Records []wire.Message
	Prior   int
	Earlier []radiance.ChatCall
}

// Run runs a call a reply made, returning what the model hears of it and the ID of the thread's result
// where that is saved already. A generate call's scenes are written, and its prompts checked, first. It fails
// only when a stop ends the turn.
func (s *Service) Run(ctx context.Context, a accounts.Account, c wire.Conversation, call Call) (result any, saved int64, err error) {
	args := call.Args
	// Chat's own arguments, which Tidied drops.
	var own struct {
		Repeat     bool
		Scenes     int
		DryRun     bool `json:"dry_run"`
		SamePerson bool `json:"same_person"`
	}
	var unwritten error
	var each *Batch
	if call.Name == "generate" && json.Unmarshal([]byte(call.Given), &own) == nil {
		if !own.DryRun {
			s.preloadGenerateModel(ctx, a, args)
		}
		before, said := promptlist.AskedBefore(call.Records[:call.Prior], call.Earlier)
		args = promptlist.Sharing(args, own.Scenes, promptlist.Latest(said))
		cut := queuedBeforeCut(call.Records)
		check := promptlist.Check{Before: before, Said: said, Repeat: own.Repeat}
		person := onePerson(own.SamePerson, args) && len(promptlist.Of(string(args))) > 1
		var how *writer.Enhancing
		if !own.DryRun && own.Scenes == 0 {
			if how, err = s.writer.Enhancing(ctx, a, c, args); err != nil {
				return nil, 0, err
			}
		}
		if how != nil {
			each = s.newBatch(ctx, a, c, batchCall{id: call.ID, tool: call.Tool, args: args, asked: call.Asked, said: said,
				before: before, cut: cut, repeat: own.Repeat, person: person, how: how})
		} else if !own.DryRun && (own.Scenes > 0 || person || len(cut) > 0 || len(promptlist.Of(string(args))) > 1 && check.Flawed(c, string(args))) {
			// Each prompt queues as it is ready, whether written or reworded; what a call cut short
			// queued never does again.
			each = s.newBatch(ctx, a, c, batchCall{id: call.ID, tool: call.Tool, args: args, asked: call.Asked, said: said,
				before: before, cut: cut, repeat: own.Repeat, person: person})
		} else {
			args, unwritten = s.writer.Drafted(ctx, a, c, args, own.Scenes, check)
		}
		if ctx.Err() != nil && each == nil {
			return nil, 0, ctx.Err()
		}
		if unwritten != nil {
			slog.Warn("Chat could not write a batch's scenes", "conversation", c.ID, "error", unwritten)
		}
	}
	// The reply is saved with its calls.
	if each != nil {
		if result, err = each.run(own.Scenes); err != nil {
			return nil, 0, err
		}
		return result, each.Saved(), nil
	}
	if errors.Is(unwritten, writer.ErrScenes) {
		return map[string]string{"error": writer.ErrScenes.Error()}, 0, nil
	}
	if unwritten != nil {
		return map[string]string{"error": unwritten.Error()}, 0, nil
	}
	if call.Name == "reuse" {
		if args, err = s.writer.Enhance(ctx, a, c, args); err != nil {
			return nil, 0, err
		}
	}
	result, err = s.runTool(ctx, a, c, call.Asked, call.Name, call.Tool, args)
	return result, 0, err
}

// Again runs a call the person ran from its card, as Run does a reply's. tell is its result as the
// model reads it.
func (s *Service) Again(ctx context.Context, a accounts.Account, c wire.Conversation, call Call, tell func(result any) string) (result any, saved int64, err error) {
	args := call.Args
	// A call its words refuse goes as it is to the tool, which says so.
	if call.Name == "generate" && !safety.Refused(call.Asked, string(args)) {
		// The person asked for this run, so a prompt they ran before stays as it is.
		var own struct {
			Scenes     int
			DryRun     bool `json:"dry_run"`
			SamePerson bool `json:"same_person"`
		}
		_ = json.Unmarshal([]byte(call.Given), &own)
		args = promptlist.Sharing(args, own.Scenes, call.Asked)
		var earlier []radiance.ChatCall
		for _, m := range call.Records {
			earlier = append(earlier, m.Calls...)
		}
		person := onePerson(own.SamePerson, args) && len(promptlist.Of(string(args))) > 1
		var how *writer.Enhancing
		if own.Scenes == 0 && !own.DryRun {
			if how, err = s.writer.Enhancing(ctx, a, c, args); err != nil {
				return nil, 0, err
			}
		}
		if (own.Scenes > 0 || person || how != nil) && !own.DryRun {
			if how != nil {
				ctx = generation.WithTyped(ctx)
			}
			_, said := promptlist.AskedBefore(call.Records[:call.Prior], nil)
			b := s.newBatch(jobrequest.WithRequest(ctx), a, c, batchCall{id: call.ID, tool: call.Tool, args: args, asked: call.Asked, said: said,
				before: promptlist.Earlier(earlier), repeat: true, rerun: true, person: person, tell: tell, how: how})
			result, err = b.run(own.Scenes)
			saved = b.Saved()
		} else if args, err = s.writer.Drafted(ctx, a, c, args, own.Scenes, promptlist.Check{Before: promptlist.Earlier(earlier), Repeat: true}); err != nil && ctx.Err() == nil {
			slog.Warn("Chat could not write a rerun's scenes", "conversation", c.ID, "error", err)
			result, err = map[string]string{"error": err.Error()}, nil
		}
	}
	if err == nil && result == nil && call.Name == "reuse" {
		args, err = s.writer.Enhance(ctx, a, c, args)
	}
	if err == nil && result == nil {
		result, err = s.runTool(generation.WithTyped(ctx), a, c, call.Asked, call.Name, call.Tool, args)
	}
	return result, saved, err
}

// callTool runs one of a turn's tool calls, returning what the model hears: the result, or why the
// tool refused. It fails only when a stop ends the turn. asked is the message the call answers.
func (s *Service) callTool(ctx context.Context, a accounts.Account, c wire.Conversation, asked, name string, tool plugin.Tool, args json.RawMessage) (any, error) {
	started := time.Now()
	if writer.WritingsOf(ctx) == nil {
		ctx, _ = writer.WithWritings(ctx, c.Model)
	}
	ctx = jobrequest.WithAsked(ctx, asked)
	result, err := tool.Call(jobrequest.WithOrigin(ctx, provenance.Origin{Kind: "chat", Ref: c.ID, Detail: c.Title}, c.ID+":"+c.Turn), a, args)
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
	return map[string]string{"error": tool.Refusal(a.Role == accounts.Administrator, args, err)}, nil
}

// preloadGenerateModel asks Radiance (non-evicting, async) to start loading the local media model a
// generate call runs on while Chat finishes writing scenes, checking prompts and naming the run.
func (s *Service) preloadGenerateModel(ctx context.Context, a accounts.Account, args json.RawMessage) {
	if s.Queue == nil {
		return
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, args)
	if err != nil || model == "" || modelnames.IsCloud(model) {
		return
	}
	base := s.Context
	if base == nil {
		base = ctx
	}
	s.wg.Go(func() {
		pctx, cancel := context.WithTimeout(base, 5*time.Second)
		defer cancel()
		s.Queue.Preload(pctx, model)
	})
}
