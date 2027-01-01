package rewriting

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/wording"
)

// togetherTask is Enhance's task for several prompts at once. Rewritten one by one, each writer adds what
// the others add too, and pictures asked for apart come out alike.
//
// Who is shown is the exception, as Chat's own instruction has it: an image model draws each alone and most
// strongly what comes first.
const togetherTask = "The user message is a JSON list of prompts made for one request, each for a picture or clip of its own that is drawn without the others. Rewrite every one, in order. What the person asks of who is shown opens each prompt, in full, and a sentence that describes one person in several stays word for word the same in each. Everything else stays as unlike as it is, with nothing added to two of them. What the person says they want, below, wins over any style."

// negativesTask is Negative Prompt's task for several prompts that otherwise run as written.
var negativesTask = prompts.Lines("The user message is a JSON list of visual generation prompts, each for a picture or clip of its own. Write a negative prompt for each, in order: "+prompts.NegativeTraits+". Never list anything its own prompt or the person asks for.",
	prompts.JSON(`{"negatives": ["<the negative prompt>"]}`)+" Give one for each prompt given.")

// together is a writer's reply of several prompts, usable once it holds each and nothing Taste rules out,
// though one may lack its model's form (as in reply) or some be too alike.
type together struct {
	Prompts []struct{ Text, Negative string }
	usable  bool
}

func (t together) Usable() bool { return t.usable }

// Together rewrites all r's prompts in one reply, in order, as Prompt does one.
func (w Writer) Together(ctx context.Context, r Request) ([]Written, error) {
	rules := r.rules()
	reply := prompts.JSON(`{"prompts": [{"text": "<the rewritten prompt>"}]}`)
	if r.WriteNegative {
		rules += "\n" + writtenNegative + " One for each prompt."
		reply = prompts.JSON(`{"prompts": [{"text": "<the rewritten prompt>", "negative": "<its negative prompt>"}]}`)
	}
	messages := prompts.Written(w.Account, prompts.Lines(rewriteTask, prompts.Craft, togetherTask)+rules+r.Asked+"\n"+reply, listed(r.Together))
	messages[1].Images = r.Images
	made, by, err := written(ctx, w, messages, func(reply *together) string {
		if len(reply.Prompts) != len(r.Together) {
			return fmt.Sprintf(`Your reply's "prompts" should hold %d prompts, one for each given.`, len(r.Together))
		}
		texts := make([]string, len(reply.Prompts))
		for i := range reply.Prompts {
			p := &reply.Prompts[i]
			p.Text, p.Negative = strings.TrimSpace(p.Text), strings.TrimSpace(p.Negative)
			if texts[i] = p.Text; p.Text == "" {
				return fmt.Sprintf(`Prompt %d of your reply had no "text".`, i+1)
			}
			if why := r.Unwanted(p.Text); why != "" {
				return why
			}
			if !r.WriteNegative {
				p.Negative = ""
			} else if p.Negative == "" {
				return fmt.Sprintf(`Prompt %d of your reply had no "negative".`, i+1)
			}
		}
		reply.usable = true
		for i, text := range texts {
			if why := r.form(text); why != "" {
				return fmt.Sprintf("Prompt %d: %s", i+1, why)
			}
		}
		if alike := drawnTogether(r.Together, texts, r.Asked); len(alike) > 0 {
			return fmt.Sprintf("Prompts %s now share much of their wording, which they did not as given. Keep what the person asks of who is shown, and write the rest of each in words of its own, adding nothing to one that another has.", strings.Join(alike, ", "))
		}
		return ""
	})
	if err != nil {
		return nil, err
	}
	// The reply used may be the first of two.
	var out []Written
	for _, p := range made.Prompts {
		out = append(out, Written{Prompt: p.Text, Negative: p.Negative, By: by})
	}
	return out, nil
}

// Negatives writes a negative prompt for each of r's prompts in one reply, leaving the prompts as they are.
func (w Writer) Negatives(ctx context.Context, r Request) ([]Written, error) {
	made, by, err := written(ctx, w, prompts.Written(w.Account, negativesTask+prompts.Beside(r.LoRAs, r.References, r.Context)+r.Steering+r.Asked, listed(r.Together)), func(reply *struct{ Negatives []string }) string {
		if len(reply.Negatives) != len(r.Together) {
			return fmt.Sprintf(`Your reply's "negatives" should hold %d negative prompts, one for each prompt given.`, len(r.Together))
		}
		for i := range reply.Negatives {
			if reply.Negatives[i] = strings.TrimSpace(reply.Negatives[i]); reply.Negatives[i] == "" {
				return fmt.Sprintf("Negative prompt %d of your reply is empty.", i+1)
			}
		}
		return ""
	})
	if err != nil {
		return nil, err
	}
	var out []Written
	for i, negative := range made.Negatives {
		out = append(out, Written{Prompt: r.Together[i], Negative: negative, By: by})
	}
	return out, nil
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
