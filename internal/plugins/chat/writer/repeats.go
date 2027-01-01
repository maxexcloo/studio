package writer

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/wording"
)

// rewriteRepeats has the prompts at positions, which repeat earlier ones, varied where the person leaves
// them open (rewriting.Repeated), and asks once more where a prompt still repeats one.
func (s *Service) rewriteRepeats(ctx context.Context, a accounts.Account, model string, c wire.Conversation, args json.RawMessage, positions []int, check promptlist.Check) (json.RawMessage, error) {
	list, again := promptlist.Of(string(args)), rewriting.Repeated(c.Variety == "low", rewriting.Asked(check.Said, c.Instructions))
	again.Flawed = func(fresh []string) string {
		for i, p := range positions {
			list[p] = fresh[i]
		}
		if given, _ := json.Marshal(map[string][]string{"prompts": list}); len(check.Repeating(c, string(given))) > 0 {
			return "Some of your prompts still repeat an earlier one or each other. Vary more of what the person leaves open, and nothing they asked for."
		}
		return ""
	}
	return s.rewritePrompts(ctx, a, model, again, wasRepeat, args, positions)
}

// completed is a prompt a writer of Chat's wrote with what Taste always includes added where it still lacks
// it, as generation refuses it otherwise, which its Prompt History shows.
func completed(ctx context.Context, always taste.Steering, prompt string) string {
	whole := always.Complete(prompt)
	Wrote(ctx, prompt, whole, provenance.PromptStep{Step: provenance.StepTaste})
	return whole
}

// OwnWords is a call's one prompt with the stock phrases it shares with others of its batch written again, but
// for what the person asked for. args hold the prompt and what the call sets aside, and asked is what else
// counts as asked for (Service.Asked). Where it fails, the prompt's history says so.
func (s *Service) OwnWords(ctx context.Context, a accounts.Account, c wire.Conversation, args json.RawMessage, stock, said []string, asked string) (string, error) {
	ctx, model := s.writerModel(ctx, a, c.Model)
	first, _ := wording.Opening(promptlist.Of(string(args))[0])
	how := rewriting.Alike(first, stock, rewriting.Asked(said, c.Instructions), asked)
	own, err := s.rewritePrompts(ctx, a, model, how, prompts.MenuText("The batch shared: "+strings.Join(stock, "; "), 300), args, []int{0})
	if err != nil {
		if ctx.Err() == nil {
			skipped(ctx, promptlist.Of(string(args))[0], notOwn)
		}
		return "", err
	}
	return promptlist.Of(string(own))[0], nil
}

// Asked is what a person asks of every picture of a chat besides what they say in it: what Chat remembers for
// them, the brief of the project it is attached to and what Taste always includes, but for what a call sets aside.
func (s *Service) Asked(ctx context.Context, a accounts.Account, c wire.Conversation, aside []string) (string, error) {
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return "", err
	}
	project, err := s.Dream().Brief(ctx, a.ID, c.ID)
	if err != nil {
		return "", err
	}
	always, err := s.Always(ctx, a.ID, "chats")
	if err != nil {
		return "", err
	}
	parts := []string{project, strings.Join(always.Without(aside).Always.Phrases(), "\n")}
	if prefs.ChatMemory != nil {
		parts = append(parts, *prefs.ChatMemory)
	}
	return prompts.Lines(parts...), nil
}

// rewritePrompts has the chat's model write the prompts at positions of a generate call's arguments again as how
// says. detail is why, for Prompt History.
func (s *Service) rewritePrompts(ctx context.Context, a accounts.Account, model string, how rewriting.Again, detail string, arguments json.RawMessage, positions []int) (json.RawMessage, error) {
	list := promptlist.Of(string(arguments))
	given := make([]string, len(positions))
	for i, p := range positions {
		given[i] = list[p]
	}
	_, unwanted, err := s.Writing(ctx, a.ID, "chats")
	if err != nil {
		return nil, err
	}
	always, err := s.Always(ctx, a.ID, "chats")
	if err != nil {
		return nil, err
	}
	var asked struct {
		SetAside []string `json:"set_aside"`
	}
	_ = json.Unmarshal(arguments, &asked)
	always = always.Without(asked.SetAside)
	how.Never, how.Unwanted = always.Phrases(), unwanted
	fresh, by, err := how.Write(ctx, rewriting.Writer{Texts: s.Texts(), Account: a, Model: model}, given)
	if err != nil {
		return nil, err
	}
	for i, p := range positions {
		if fresh[i] != "" {
			Wrote(ctx, list[p], fresh[i], provenance.PromptStep{Step: provenance.StepReworded, Model: by, Detail: detail})
			list[p] = completed(ctx, always, fresh[i])
		}
	}
	var args map[string]json.RawMessage
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, err
	}
	return promptlist.With(args, list)
}
