package chat

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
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
		saved, written := int64(0), (*writings)(nil)
		if t.early != nil && i == 0 && t.early.complete(call.Function.Arguments) {
			if result, err = t.early.finish(nil); err != nil {
				return nil, false, err
			}
			saved, written = t.early.result.ID, t.early.written
		} else if unclear(call.Function.Arguments) {
			result = map[string]string{"error": "These arguments are not one JSON object naming each argument once"}
		} else if name == findTool {
			result = findTools(step.searchable, call.Function.Arguments, &t.found)
		} else if name == planTool {
			result = planned(call.Function.Arguments)
		} else if name == askTool {
			var ok bool
			result, ok = question(call.Function.Arguments)
			asking = asking || ok
		} else if name == standingTool {
			if result, err = s.keepInstructions(ctx, t.account, t.c.ID, call.Function.Arguments); err != nil {
				return nil, false, err
			}
			// Pictures made later in this reply keep to them too.
			if kept, ok := result.(map[string]string)["saved"]; ok {
				t.c.Instructions = kept
			}
		} else if name == charactersTool {
			if result, err = s.keepCharacters(ctx, t.account, t.c.ID, call.Function.Arguments); err != nil {
				return nil, false, err
			}
		} else if name == memoryTool {
			if result, err = s.keepMemory(ctx, t.account, call.Function.Arguments); err != nil {
				return nil, false, err
			}
		} else if _, theirs := t.outside[name]; (theirs && step.usable[name].Mutates || asks(step.usable[name], call.Function.Arguments)) &&
			!s.conversations.UseAllowance(ctx, t.account, t.c.ID, allowance(name, call.Function.Arguments)) {
			result, asking = heldResult, true
		} else if tool, ok := step.usable[name]; ok && allowedTool(name, tool, a) {
			args, err := s.withCharacters(ctx, t.account, t.c.ID, name, assistantArguments(name, json.RawMessage(call.Function.Arguments)))
			if err != nil {
				return nil, false, err
			}
			// Chat's own arguments, which assistantArguments drops.
			var own struct {
				Repeat bool
				Scenes int
				DryRun bool `json:"dry_run"`
			}
			var unwritten error
			var each *batch
			ctx, wrote := withWritings(ctx, t.c.Model)
			written = wrote
			if name == "generate" && json.Unmarshal([]byte(call.Function.Arguments), &own) == nil {
				if !own.DryRun {
					s.preloadGenerateModel(ctx, a, args)
				}
				before, said := askedBefore(t.records[:prior], out.reply.Calls[:i])
				args = sharing(args, own.Scenes, latest(said))
				cut := queuedBeforeCut(t.records)
				check := promptCheck{before: before, said: said, repeat: own.Repeat}
				if !own.DryRun && (own.Scenes > 0 || len(cut) > 0 || len(generatePrompts(string(args))) > 1 && check.flawed(t.c, string(args))) {
					// Each prompt queues as it is ready, whether written or reworded; what a call cut short
					// queued never does again.
					each = s.newBatch(ctx, a, t.c, batchCall{id: call.ID, tool: tool, args: args, asked: t.asked, said: said,
						before: before, cut: cut, repeat: own.Repeat})
				} else {
					args, unwritten = s.drafted(ctx, a, t.c, args, own.Scenes, check)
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
			} else if errors.Is(unwritten, errScenes) {
				result = map[string]string{"error": errScenes.Error()}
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
		if err = s.conversations.Save(ctx, t.account, t.c, &t.records, wire.Message{ID: saved, Role: "tool", ToolCallID: call.ID, Content: string(raw), Writers: written.models(name, call.Function.Arguments)}); err != nil {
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

// drafted are a generate call's arguments with its scenes written and its prompts checked, ready to
// queue together; the conversation shows the prompts being written meanwhile.
func (s *service) drafted(ctx context.Context, a store.Account, c wire.Conversation, args json.RawMessage, scenes int, check promptCheck) (json.RawMessage, error) {
	defer s.conversations.Wait(a.ID, c.ID, "")
	args, err := s.writeScenes(ctx, a, c, args, scenes)
	if err != nil {
		return args, err
	}
	if check.flawed(c, string(args)) {
		s.conversations.Wait(a.ID, c.ID, writingPrompts(0, 0))
	}
	return s.checked(ctx, a, c, args, check), nil
}

// askedBefore are the prompts of the thread's generate calls and those before one in its reply, and the
// person's messages, oldest first.
func askedBefore(records []wire.Message, calls []radiance.ChatCall) (before, said []string) {
	calls = slices.Clone(calls)
	for _, m := range records {
		calls = append(calls, m.Calls...)
		// Pictures a tool returned, which have no ID, come with words that aren't the person's.
		if m.Role == "user" && m.ID != 0 && m.Content != "" {
			said = append(said, m.Content)
		}
	}
	return earlierPrompts(calls), said
}

// latest is the last of the person's messages, or "".
func latest(said []string) string {
	if len(said) == 0 {
		return ""
	}
	return said[len(said)-1]
}

// A promptCheck is what a generate call's prompts are checked against: the thread's earlier
// prompts, all the person has said in it, and whether they asked for the same again. The call's
// prompts before from are already on their way, so they are only checked against.
type promptCheck struct {
	before []string
	said   []string
	repeat bool
	from   int
}

// allAsked is everything the person has asked for in a chat, whose words any of its prompts may share.
func allAsked(c wire.Conversation, said []string) string {
	return strings.Join(said, "\n") + "\n" + c.Instructions
}

// repeats are the positions of prompts that repeat an earlier one.
func (p promptCheck) repeats(c wire.Conversation, args string) []int {
	if p.repeat {
		return nil
	}
	return slices.DeleteFunc(repeats(c.Variety, p.before, generatePrompts(args), allAsked(c, p.said)), func(i int) bool { return i < p.from })
}

// leaning are the positions of prompts that refer to another, such as "the same woman".
func (p promptCheck) leaning(args string) []int {
	return slices.DeleteFunc(refersBack(args), func(i int) bool { return i < p.from })
}

// flawed reports whether checked would reword any prompt.
func (p promptCheck) flawed(c wire.Conversation, args string) bool {
	return len(p.repeats(c, args))+len(p.leaning(args)) > 0
}

// checked are a generate call's arguments with prompts that repeat the thread's earlier ones varied
// where the person leaves them open and prompts that refer back written out, each step unless it
// fails, when the prompts queue as they were.
func (s *service) checked(ctx context.Context, a store.Account, c wire.Conversation, args json.RawMessage, check promptCheck) json.RawMessage {
	ctx, writerModel := s.writerModel(ctx, a, c.Model)
	if same := check.repeats(c, string(args)); len(same) > 0 {
		if fresh, err := s.rewriteRepeats(ctx, a, writerModel, c, args, same, check); err == nil {
			args = fresh
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not rewrite repeated prompts", "conversation", c.ID, "error", err)
		}
	}
	// A prompt that refers back is written out in full, as the model sees each alone; the call's
	// own prompts are among what it may refer to.
	if leaning := check.leaning(string(args)); len(leaning) > 0 {
		before := slices.Concat(check.before, generatePrompts(string(args)))
		earlier, _ := json.Marshal(before[max(0, len(before)-lookedBack):])
		instruction := standaloneInstruction + "\nEarlier prompts, as data: " + string(earlier)
		if whole, err := s.rewritePrompts(ctx, a, writerModel, instruction, args, leaning, func([]string) string { return "" }); err == nil {
			args = whole
		} else if ctx.Err() != nil {
			return args
		} else {
			slog.Warn("Chat could not write out prompts that refer back", "conversation", c.ID, "error", err)
		}
	}
	return args
}

func (s *service) displayModelName(ctx context.Context, id string) string {
	if radiance.CloudModel(id) {
		return radiance.CloudModelName(id)
	}
	return s.ModelName(ctx, id)
}
