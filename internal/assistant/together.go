package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/wording"
)

// Enhanced is a prompt as Enhance rewrote it, with the negative prompt its add-on wrote, if any.
type Enhanced struct{ Prompt, Negative string }

// togetherTask is Enhance's task for several prompts at once. Rewritten one by one, each writer adds what
// the others add too, and pictures asked for apart come out alike.
//
// Who is shown is the exception, as Chat's own instruction has it: an image model draws each alone and most
// strongly what comes first.
const togetherTask = "The user message is a JSON list of prompts made for one request, each for a picture or clip of its own that is drawn without the others. Rewrite every one, in order. What the person asks of who is shown opens each prompt, in full, and a sentence that describes one person in several stays word for word the same in each. Everything else stays as unlike as it is, with nothing added to two of them. What the person says they want, below, wins over any style."

// negativesTask is Negative Prompt's task for several prompts that otherwise run as written.
var negativesTask = prompts.Lines("The user message is a JSON list of visual generation prompts, each for a picture or clip of its own. Write a negative prompt for each, in order: "+prompts.NegativeTraits+". Never list anything its own prompt or the person asks for.",
	prompts.JSON(`{"negatives": ["<the negative prompt>"]}`)+" Give one for each prompt given.")

// batchJob is the text job that rewrites several prompts, whose reply grows with them.
const batchJob = "enhance-batch"

// EnhanceTogether rewrites several prompts of one request in one reply, as rewrite does one: input's level and
// add-ons, for its model. asked is what the person said of them, and aside the words Taste always includes that it goes against. It returns them in order, and the guide they
// followed for Prompt History.
func (s *Service) EnhanceTogether(ctx context.Context, a accounts.Account, input Input, together []string, asked string, aside []string) ([]Enhanced, string, error) {
	input.Action, input.Prompt, input.together, input.asked, input.setAside = "rewrite", strings.Join(together, "\n"), together, asked, aside
	draft, err := s.Assist(asking.WithPrompts(ctx, len(together)), a, input)
	return draft.together, draft.Guide, err
}

// Unenhanced is why prompts could not be rewritten, as a job that could not be enhanced says it.
func Unenhanced(err error) string { return unenhanced(err).Error() }

// negativesOnly is negativeOnly for several prompts, whose negatives one reply writes.
func (s *Service) negativesOnly(ctx context.Context, a accounts.Account, input Input, write bool) (Draft, error) {
	var out Draft
	for _, prompt := range input.together {
		out.together = append(out.together, Enhanced{Prompt: prompt})
	}
	if !write || input.GenerationModel == "" {
		return out, nil
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return Draft{}, err
	}
	c, err := s.Generation(ctx, models, input.GenerationModel)
	if err != nil || !c.Negative {
		return out, err
	}
	steering, _, err := s.avoiding(ctx, a.ID, input.Prompt)
	if err != nil {
		return Draft{}, err
	}
	written, err := choosing.WriteAs(ctx, s.Texts(), a, input.Model, Written(a, negativesTask+draftContext(input)+steering+input.asked, listed(input.together)), func(reply *struct{ Negatives []string }) string {
		if len(reply.Negatives) != len(input.together) {
			return fmt.Sprintf(`Your reply's "negatives" should hold %d negative prompts, one for each prompt given.`, len(input.together))
		}
		for i := range reply.Negatives {
			if reply.Negatives[i] = strings.TrimSpace(reply.Negatives[i]); reply.Negatives[i] == "" {
				return fmt.Sprintf("Negative prompt %d of your reply is empty.", i+1)
			}
		}
		return ""
	})
	if err != nil {
		return Draft{}, err
	}
	for i, negative := range written.Negatives {
		out.together[i].Negative = negative
	}
	return out, nil
}

// together is a writer's reply of several prompts, usable once it holds each and nothing Taste rules out,
// though one may lack its model's form (as in assisted) or some be too alike.
type together struct {
	Prompts []struct{ Text, Negative string }
	usable  bool
}

func (t together) Usable() bool { return t.usable }

// rewriteTogether asks for the rewrite Assist has set out in rules, of all input's prompts in one reply.
func (s *Service) rewriteTogether(ctx context.Context, a accounts.Account, input Input, rules string, kin []string, seesImages, followed, writeNegative bool, unwanted, form func(string) string) (Draft, error) {
	var draft Draft
	reply := prompts.JSON(`{"prompts": [{"text": "<the rewritten prompt>"}]}`)
	if writeNegative {
		rules += "\n" + writtenNegative + " One for each prompt."
		reply = prompts.JSON(`{"prompts": [{"text": "<the rewritten prompt>", "negative": "<its negative prompt>"}]}`)
	}
	messages := Written(a, prompts.Lines(rewriteTask, prompts.Craft, togetherTask)+rules+input.asked+"\n"+reply, listed(input.together))
	var err error
	if seesImages {
		if messages[1].Images, err = s.ImageURLs(ctx, a.ID, input.ReferenceIDs[:min(capability.MaxReferences, len(input.ReferenceIDs))]); err != nil {
			return draft, err
		}
	}
	if followed {
		if draft.Guide, err = libraryguides.Name(ctx, s.Store, a, kin); err != nil {
			return draft, err
		}
	}
	written, err := choosing.WriteAs(ctx, s.Texts(), a, input.Model, messages, func(reply *together) string {
		if len(reply.Prompts) != len(input.together) {
			return fmt.Sprintf(`Your reply's "prompts" should hold %d prompts, one for each given.`, len(input.together))
		}
		texts := make([]string, len(reply.Prompts))
		for i := range reply.Prompts {
			p := &reply.Prompts[i]
			p.Text, p.Negative = strings.TrimSpace(p.Text), strings.TrimSpace(p.Negative)
			if texts[i] = p.Text; p.Text == "" {
				return fmt.Sprintf(`Prompt %d of your reply had no "text".`, i+1)
			}
			if why := unwanted(p.Text); why != "" {
				return why
			}
			if !writeNegative {
				p.Negative = ""
			} else if p.Negative == "" {
				return fmt.Sprintf(`Prompt %d of your reply had no "negative".`, i+1)
			}
		}
		reply.usable = true
		for i, text := range texts {
			if why := form(text); why != "" {
				return fmt.Sprintf("Prompt %d: %s", i+1, why)
			}
		}
		if alike := drawnTogether(input.together, texts, input.asked); len(alike) > 0 {
			return fmt.Sprintf("Prompts %s now share much of their wording, which they did not as given. Keep what the person asks of who is shown, and write the rest of each in words of its own, adding nothing to one that another has.", strings.Join(alike, ", "))
		}
		return ""
	})
	if err != nil {
		return draft, err
	}
	// The reply used may be the first of two.
	for _, p := range written.Prompts {
		draft.together = append(draft.together, Enhanced{Prompt: p.Text, Negative: p.Negative})
	}
	return draft, nil
}

func listed(prompts []string) string {
	raw, _ := json.Marshal(prompts)
	return string(raw)
}

// drawnCloser is how much more alike (wording.Overlap) a rewrite must make two prompts to have drawn them
// together: less is what tidying each of them does.
const drawnCloser = 0.15

// drawnTogether are the places, from 1, of the prompts a rewrite made clearly more alike than they were,
// but for the words the person asked for, which every one may hold.
func drawnTogether(before, after []string, asked string) []string {
	var out []string
	for i := range after {
		for j := range after {
			if now := wording.Overlap(after[i], after[j], asked); i != j && now >= wording.Akin && now >= wording.Overlap(before[i], before[j], asked)+drawnCloser {
				out = append(out, strconv.Itoa(i+1))
				break
			}
		}
	}
	return out
}
