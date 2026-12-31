package rewriting

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

// lookedBack is how many of a thread's latest prompts are shown to a writer that takes from them what
// a prompt refers to.
const lookedBack = 30

// mostSaid is about how many bytes of the person's messages a rewriter is shown, the newest first.
const mostSaid = 24000

// eachRewritten is the reply of a writer rewriting several prompts.
var eachRewritten = prompts.JSON(`{"prompts": ["<prompt>"]}`) + " Give one for each prompt given, in order."

// keepAsked holds a rewriter to what the person asked for.
const keepAsked = `Keep who is shown as written, and everything the person asked for below, in any of their messages unless a later one changes it, and never add anything they rule out.`

var rewriteInstruction = prompts.Lines(`Some of the person's visual generation prompts nearly copy earlier ones. Rewrite each as another picture of the same subject, in the same style and about as long, varying only what the person leaves open.`,
	keepAsked, prompts.Craft, eachRewritten)

// closeInstruction is rewriteInstruction for a chat at low Variety, whose prompts stay close.
var closeInstruction = prompts.Lines(`Some of the person's visual generation prompts repeat earlier ones word for word. Rewrite each with one or two small details changed, no two alike, and keep everything else as written.`,
	keepAsked, eachRewritten)

var standaloneInstruction = prompts.Lines(`Some of the person's visual generation prompts lean on another prompt or an earlier turn. The generation model sees each prompt alone. Rewrite each so it is complete on its own: spell out what it refers to from the earlier prompts, a person word for word as they first described them, and keep everything else as written.`,
	eachRewritten)

// ownInstruction leaves what was asked for to a writer that reads it: a check of words can't tell it from stock
// where it is said in other words or another language.
var ownInstruction = prompts.Lines(`This is the rest of a prompt for one picture of a batch, after its opening, which stays as it is. Other prompts of the batch say some of it in the same words. Where such wording is something the person asks for below, in whatever words or language, keep it as it is, where it is and as strong. Otherwise say it in words that belong to this picture alone, or leave it out where it tells nothing of this picture. Change nothing else.`,
	eachRewritten)

// Asked is what a rewriter is told of what the person asked for: their messages, oldest first and
// the oldest left out past mostSaid, then the chat's standing instructions.
func Asked(said []string, standing string) string {
	from, size := len(said), 0
	for from > 0 && (from == len(said) || size+len(said[from-1]) <= mostSaid) {
		from--
		size += len(said[from])
	}
	var out string
	if from < len(said) {
		messages, _ := json.Marshal(said[from:])
		out = "\nThe person's messages in this chat, oldest first, for what they want shown and left out: " + string(messages)
	}
	if standing = strings.TrimSpace(standing); standing != "" {
		out += "\nThe person's standing instructions for this chat, which hold unless a message says otherwise:\n" + standing
	}
	return out
}

// Again has a chat's prompts written again (Repeated, Leaning, Alike).
type Again struct {
	instruction string
	// opening is the start of a prompt that its writer isn't given and can't change.
	opening string
	// Never is what the person's taste rules out, and Unwanted says why a prompt goes against it, or "".
	Never    []string
	Unwanted func(string) string
	// Flawed is why the first reply should be written again, though it could be used, or "". Nil is never.
	Flawed func(fresh []string) string
}

// Repeated are prompts that repeat earlier ones, to vary where the person leaves them open, or with a detail
// changed in one near, a chat that keeps its prompts close. The writer is told all the person asked for (Asked), but not
// the earlier prompts, as one shown them copies them.
func Repeated(near bool, asked string) Again {
	if near {
		return Again{instruction: closeInstruction + asked}
	}
	return Again{instruction: rewriteInstruction + asked}
}

// Leaning are prompts that refer to another, to write out in full, as the model sees each alone. earlier are those
// they may refer to, oldest first.
func Leaning(earlier []string) Again {
	shown, _ := json.Marshal(earlier[max(0, len(earlier)-lookedBack):])
	return Again{instruction: standaloneInstruction + "\nEarlier prompts, as data: " + string(shown)}
}

// Alike is a prompt after its opening, which shares the phrases of stock with others of its batch. asked is what
// the person asked for (Asked), and every what they ask of every picture besides.
func Alike(opening string, stock []string, asked, every string) Again {
	shared, _ := json.Marshal(stock)
	again := Again{opening: opening, instruction: ownInstruction + "\nWhat others say too, as data: " + string(shared) + "\nThe opening, as data: " + opening + asked}
	if every != "" {
		again.instruction += "\nWhat else they ask of every picture, as data:\n" + every
	}
	return again
}

// rewrites is a rewriter's reply, usable once it holds each prompt and nothing Taste rules out.
type rewrites struct {
	Prompts []string
	usable  bool
}

func (r rewrites) Usable() bool { return r.usable }

// Write is each of list written again, or "" for one that stays as it was, and the text model that wrote them.
func (r Again) Write(ctx context.Context, w Writer, list []string) (fresh []string, by string, err error) {
	repeating := make([]string, len(list))
	for i, prompt := range list {
		repeating[i] = strings.TrimPrefix(prompt, r.opening)
	}
	given, _ := json.Marshal(repeating)
	ctx = asking.WithPrompts(asking.WithJob(ctx, "chat-prompts"), len(list))
	reply, by, err := written(ctx, w, prompts.Written(w.Account, prompts.Lines(r.instruction, taste.Never(r.Never)), string(given)), func(reply *rewrites) string {
		if len(reply.Prompts) != len(list) {
			return fmt.Sprintf(`Your reply's "prompts" should hold %d prompts, one for each given.`, len(list))
		}
		if why := r.Unwanted(strings.Join(reply.Prompts, "\n")); why != "" {
			return why
		}
		reply.usable = true
		if r.Flawed == nil {
			return ""
		}
		return r.Flawed(reply.Prompts)
	})
	if err != nil {
		return nil, "", err
	}
	fresh = make([]string, len(list))
	for i := range list {
		if prompt := strings.TrimSpace(reply.Prompts[i]); prompt != "" && (r.opening == "" || prompt != strings.TrimSpace(repeating[i])) {
			fresh[i] = r.opening + prompt
		}
	}
	return fresh, by, nil
}
