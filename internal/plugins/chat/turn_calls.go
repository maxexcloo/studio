package chat

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/plugins/chat/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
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
		err = t.early.saveReply(ctx, &t.records, whole)
	} else {
		err = s.conversations.Save(ctx, t.account, t.c, &t.records, whole)
	}
	if err != nil {
		return nil, false, err
	}
	// Images a tool returned follow its results as a message the model sees but chat doesn't keep.
	for i, call := range out.reply.Calls {
		a, err := s.Store.EnabledAccount(ctx, t.account)
		if err != nil {
			return nil, false, err
		}
		name := call.Function.Name
		result := any(map[string]string{"error": "This tool is unavailable"})
		// A batch saves its result as its prompts queue, which the whole one then replaces.
		saved, written := int64(0), (*writer.Writings)(nil)
		if t.early != nil && i == 0 && t.early.complete(call.Function.Arguments) {
			if result, err = t.early.finish(nil); err != nil {
				return nil, false, err
			}
			saved, written = t.early.result.ID, t.early.written
		} else if calls.Unclear(call.Function.Arguments) {
			result = map[string]string{"error": "These arguments are not one JSON object naming each argument once"}
		} else if answer, waits, own, err := s.calls.Answer(ctx, t.account, &t.c, name, call.Function.Arguments, step.Searchable, &t.found); err != nil {
			return nil, false, err
		} else if own {
			result, asking = answer, asking || waits
		} else if _, theirs := t.Outside[name]; (theirs && step.Usable[name].Mutates || calls.Asks(step.Usable[name], call.Function.Arguments)) &&
			!s.conversations.UseAllowance(ctx, t.account, t.c.ID, calls.Allowance(name, call.Function.Arguments)) {
			result, asking = calls.HeldResult, true
		} else if tool, ok := step.Usable[name]; ok && calls.Allowed(name, tool, a) {
			args, err := s.calls.WithCharacters(ctx, t.account, t.c.ID, name, calls.Tidied(name, json.RawMessage(call.Function.Arguments)))
			if err != nil {
				return nil, false, err
			}
			// Chat's own arguments, which Tidied drops.
			var own struct {
				Repeat bool
				Scenes int
				DryRun bool `json:"dry_run"`
			}
			var unwritten error
			var each *batch
			ctx, wrote := writer.WithWritings(ctx, t.c.Model)
			if calls.Rerunnable[name] {
				written = wrote
			}
			if name == "generate" && json.Unmarshal([]byte(call.Function.Arguments), &own) == nil {
				if !own.DryRun {
					s.preloadGenerateModel(ctx, a, args)
				}
				before, said := writer.AskedBefore(t.records[:prior], out.reply.Calls[:i])
				args = writer.Sharing(args, own.Scenes, writer.Latest(said))
				cut := queuedBeforeCut(t.records)
				check := writer.PromptCheck{Before: before, Said: said, Repeat: own.Repeat}
				if !own.DryRun && (own.Scenes > 0 || len(cut) > 0 || len(writer.GeneratePrompts(string(args))) > 1 && check.Flawed(t.c, string(args))) {
					// Each prompt queues as it is ready, whether written or reworded; what a call cut short
					// queued never does again.
					each = s.newBatch(ctx, a, t.c, batchCall{id: call.ID, tool: tool, args: args, asked: t.asked, said: said,
						before: before, cut: cut, repeat: own.Repeat})
				} else {
					args, unwritten = s.writer.Drafted(ctx, a, t.c, args, own.Scenes, check)
				}
				if ctx.Err() != nil && each == nil {
					return nil, false, ctx.Err()
				}
				if unwritten != nil {
					slog.Warn("Chat could not write a batch's scenes", "conversation", t.c.ID, "error", unwritten)
				}
			}
			// The reply is saved with its calls.
			if each != nil {
				if result, err = each.run(own.Scenes); err != nil {
					return nil, false, err
				}
				saved = each.result.ID
			} else if errors.Is(unwritten, writer.ErrScenes) {
				result = map[string]string{"error": writer.ErrScenes.Error()}
			} else if unwritten != nil {
				result = map[string]string{"error": unwritten.Error()}
			} else if result, err = s.runTool(ctx, a, t.c, t.asked, name, tool, args); err != nil {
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

// preloadGenerateModel asks Radiance (non-evicting, async) to start loading the local media model a
// generate call runs on while Chat finishes writing scenes, checking prompts and naming the run.
func (s *service) preloadGenerateModel(ctx context.Context, a store.Account, args json.RawMessage) {
	if s.Queue == nil {
		return
	}
	model, err := tools.GenerateModel(ctx, s.Services, a, args)
	if err != nil || model == "" || radiance.CloudModel(model) {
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
