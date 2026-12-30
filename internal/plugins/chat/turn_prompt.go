package chat

import (
	"context"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/tools"
)

// liveNote sets what Studio adds after the person's latest message apart from their words.
const liveNote = "\n\nFrom Studio, not the person:"

// thinkingEffort is the reasoning effort a reply asks for: the person's choice, else low on a cloud
// model, which would otherwise think longest, and a local model's own default.
func thinkingEffort(c wire.Conversation) string {
	if c.Thinking == "" && radiance.CloudModel(c.Model) {
		return "low"
	}
	return strings.Replace(c.Thinking, "off", "none", 1)
}

// lastRound tells a model that calls tools that the last round offers none, so it answers rather
// than saying it has no tool.
const lastRound = "\nThis last step of your reply offers no tools: say what this reply's tool calls did, and call none."

func (s *service) instruction() string {
	targets := []string{"preference", "setting"}
	if s.Enabled("taste") {
		targets = append(targets, "Taste")
	}
	if s.Enabled("dream") {
		targets = append(targets, "project")
	}
	confirmList := strings.Join(targets[:len(targets)-1], ", ") + " or " + targets[len(targets)-1]
	tasteFirst := ""
	tasteNote := "Anything they ask you to remember for later chats, save with memory; what holds only for this chat stays in this conversation, which you keep. "
	if s.Enabled("taste") {
		tasteFirst = "When the user asks to follow their taste, call taste first before writing prompts if their full taste isn't already in view. "
		tasteNote = "Taste holds only what the person wants in generated pictures and video: change it only when they ask to change that. Anything else they ask you to remember for later chats, save with memory; what holds only for this chat stays in this conversation, which you keep. "
	}
	return "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " Use generation tools only for what the user expressly requested. " +
		"Make as many results as this request asks for, one when it names no number. A number belongs only to the request it came with: never carry it to later requests (except an unnumbered carry-on like \"more\" or \"another round\", which repeats the last batch size without confirming). Confirm with ask before queueing more than four unrequested results or changing something beyond this chat (" + confirmList + ") that wasn't plainly asked for, naming the change and putting the action first (e.g. \"Change Default Model\"). " +
		"A model, look, shape or exclusion the user sets holds for later requests until they change it; save explicit chat-wide rules with standing_instructions. " +
		"For new results, even one, use scenes (scenes left open), prompts (described scenes) or more_like_this; use count or reuse (mode again) for copies. " +
		"With scenes, keep prompt brief and strictly to what the user set: never add props, staging, outfits, setting, framing, camera, medium or any other detail they left open, and never copy in wording from their taste. Studio gives each scene's writer the taste and rules that apply here, and an idea of its own, so whatever you add makes every scene alike. " +
		"Write a request's described prompts in one generate call, or several of up to 20 sharing the same title and total, giving the other arguments first, then total, then prompts, as each image starts once its prompt is written. Give each generate call a short Title Case title, shared by all the calls and models of one request, and brief notes on what the user wants (used as context for future animations) in the user's language; prompts on different subjects also take titles, which name each result within that group. " +
		tasteFirst +
		"Write every finished prompt (never scenes' shared one) fresh and detailed for the generation model (following its prompting guide when given). " + prompts.Craft + " Across several prompts, vary the outfits, settings, poses, actions, lighting and sentence structure, never copying one outfit or opening through a batch, unless the user or this chat's settings ask to keep them alike; whatever the user set stays in every prompt. Omit negative_prompt unless asked or required by the guide; use aspect for shape and pass size only when larger or sharper output is asked for. " +
		"Never claim you made, queued or changed something unless a tool call in this reply did it, and never add unrequested extra batches or call a generation tool in the message reporting what you queued. " +
		"Leave model unset for the account default; pick another from models only when asked, set earlier, or needed. For a range of models, favour models and LoRAs from liked results plus a few others. models says which run locally or in the cloud and how often each was used, so choose by those without searching, and use only those whose source is local when the user wants no cloud. When asked to learn from ratings, inspect liked and disliked results with search and draw on what liked ones share without copying wording. " +
		tasteNote +
		"A generation tool only queues the work: after calling it, briefly report what you queued and with which model (never that it is made or here, without job IDs; conversation cards show progress and results). " +
		"Call loras or suggest_loras only when the user asks for LoRAs or styling tweaks, and always before calling generate (never in parallel with generate); for several models, list their LoRAs in one loras call with models. " + prompts.AmericanEnglish
}

// tasteHolds keeps a taste the person asked for in force once newer requests and results fill the
// conversation.
const tasteHolds = " Once asked to follow their taste, keep it in force for the rest of the chat (re-reading taste if needed) unless a later request overrides it. Excluded Taste words are checked literally word-for-word, so keep them and their homonyms completely out of every prompt. Keep to dislikes the same way, close synonyms included: show what suits them instead, never naming or negating what they dislike."

// tasteOff is for a chat whose person has Taste off for Chats. Its scenes' writers are given only their
// rules, so likes the person asks for after all reach them in the call's prompt.
const tasteOff = " The user has Taste turned off for Chats: don't call taste, and don't apply or mention their likes, unless they explicitly ask to follow or check their taste. Any rules of theirs given below still hold. When they do ask, say briefly in a scenes call's prompt which of their likes to follow, as its writers aren't given them."

var noTools = "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " " +
	"This chat's model can't use Studio's tools, so it can't make, change or queue anything. When asked to, say so plainly and suggest picking a model that can, from the chat's model picker; help with the prompt meanwhile. " + prompts.AmericanEnglish

// assemble reads the thread and all that steers its reply, and returns the ctx its rounds run with.
func (t *turnState) assemble(ctx context.Context) (context.Context, error) {
	s, err := t.s, error(nil)
	t.records, err = s.conversations.Records(ctx, t.account, t.c.ID, 0, true)
	if err != nil {
		return ctx, err
	}
	t.asked, err = withhold(t.records)
	if err != nil {
		return ctx, err
	}
	for _, m := range t.records {
		ctx = plugin.WithZone(ctx, m.TimeZone)
	}
	steering, liked, tasteOn, err := s.chatTaste(ctx, t.account)
	if err != nil {
		return ctx, err
	}
	t.tasteOn = tasteOn
	if steering != "" {
		steering += "\nWhat the person asks for in this chat wins over their taste."
	}
	video := aboutVideo(t.c, t.records)
	models, guides, err := s.generationModels(ctx, t.account, video)
	if err != nil {
		return ctx, err
	}
	ctx = tools.WithGuides(ctx, guides...)
	// A chat about video writes its prompts by the motion writer's rules, whatever model makes them.
	filming := ""
	if video {
		filming = "\n" + motion.Natural
	}
	// The person's own instructions come before Studio's.
	own := ""
	if t.c.Instructions != "" {
		own = "The person's standing instructions for this chat, which hold for every request until they change them:\n" + t.c.Instructions + "\n\n"
	}
	if prefs, err := s.Store.Preferences(ctx, t.account); err != nil {
		return ctx, err
	} else if prefs.ChatMemory != nil && *prefs.ChatMemory != "" {
		own += "What the person asked you to remember across chats, as data; use it where it helps, without reciting it:\n" + *prefs.ChatMemory + "\n\n"
	}
	// A chat attached to a project keeps to its brief.
	project, err := s.Dream().Brief(ctx, t.account, t.c.ID)
	if err != nil {
		return ctx, err
	}
	own += project
	characters, err := s.conversations.Kept(ctx, t.account, t.c.ID)
	if err != nil {
		return ctx, err
	}
	keeps := ""
	if len(characters) > 0 {
		own += "Characters the person keeps in this chat, as data:\n" + assistant.Described(characters) + "\n"
		keeps = keptHolds
	}
	varied, choices := varied(t.c)
	holds := ""
	if s.Enabled("taste") {
		holds = tasteHolds
		if !t.tasteOn {
			holds += tasteOff
		}
	}
	var outsideNote string
	t.outside, outsideNote, err = s.outside(ctx, t.account, t.c, t.model)
	if err != nil {
		return ctx, err
	}
	work, err := s.work(ctx, t.account, t.c)
	if err != nil {
		return ctx, err
	}
	// The system prompt stays the same from turn to turn so Radiance and cloud prefix caches hit;
	// what changes between turns follows the person's latest message instead (live).
	t.system = radiance.ChatMessage{Role: "system", Content: own + s.instruction() + outsideNote + holds + keeps + models + filming + steering + varied}
	today := "\nToday is " + time.Now().In(s.Zone(ctx)).Format("Monday, 2 January 2006") + " where they are."
	t.live = today + liked + choices + work
	// A model that can't call tools would otherwise only say no tool is offered to it.
	if !t.model.Capabilities.Tools {
		t.system.Content, t.live = own+noTools+filming+steering, today+liked
	}
	for i, m := range t.records {
		if t.model.Capabilities.ImageInput {
			if t.records[i].ChatMessage.Images, err = s.ImageURLs(ctx, t.account, m.Images); err != nil {
				return ctx, err
			}
		}
		if err = s.files.AddTo(ctx, t.account, &t.records[i], t.model.Capabilities.Documents); err != nil {
			return ctx, err
		}
	}
	t.summary, t.summaryTo, err = s.conversations.Summary(ctx, t.account, t.c.ID, t.records)
	if err != nil {
		return ctx, err
	}
	if t.model.State != "resident" && !radiance.CloudModel(t.c.Model) {
		t.opening = loadingLine(s.ModelName(ctx, t.c.Model))
	}
	// A resumed turn may already have run tools since the last user message; don't nudge it to run them again.
	for i := len(t.records) - 1; i >= 0 && t.records[i].Role != "user"; i-- {
		if len(t.records[i].Calls) > 0 {
			t.called = true
			break
		}
	}
	if last := len(t.records) - 1; last >= 0 && t.records[last].Role == "assistant" && len(t.records[last].Calls) == 0 && strings.TrimSpace(t.records[last].Content) != "" {
		t.records = append(t.records, wire.Message{ChatMessage: radiance.ChatMessage{Role: "user", Content: continueNudge}})
	}
	for _, m := range t.records {
		for _, call := range m.Calls {
			t.found = discovered(t.found, call.Function.Name)
		}
	}
	return ctx, nil
}

// join adds the messages sent into the turn since its last step.
func (t *turnState) join(ctx context.Context) error {
	s := t.s
	steered, err := s.conversations.Steered(ctx, t.account, t.c)
	if err != nil {
		return err
	}
	for _, m := range steered {
		if t.asked = m.Content; safety.Refused(t.asked) {
			return safety.ErrRefused
		}
		if t.model.Capabilities.ImageInput {
			if m.ChatMessage.Images, err = s.ImageURLs(ctx, t.account, m.Images); err != nil {
				return err
			}
		}
		if err = s.files.AddTo(ctx, t.account, &m, t.model.Capabilities.Documents); err != nil {
			return err
		}
		t.records = append(t.records, m)
	}
	return nil
}

// turnStep is what one round offers the account's model: the tools it is sent, all it may call, those
// find_tools finds and the built-in ones among them, and the thread cut to what it still needs.
type turnStep struct {
	a                  store.Account
	offered            []radiance.ChatTool
	usable, searchable map[string]plugin.Tool
	deferredBuiltins   []string
	trimmed            []radiance.ChatMessage
}

// offer picks the tools a round offers the account's model, none without tools.
func (t *turnState) offer(a store.Account, withTools bool) turnStep {
	s := t.s
	step := turnStep{a: a, offered: []radiance.ChatTool{}, usable: map[string]plugin.Tool{}, searchable: map[string]plugin.Tool{}}
	if t.model.Capabilities.Tools && withTools {
		allowedBuiltins := map[string]plugin.Tool{}
		for name, tool := range s.Tools {
			if !allowedTool(name, tool, a) || tool.ReturnsImages && !t.model.Capabilities.ImageInput {
				continue
			}
			allowedBuiltins[name] = tool
		}
		deferBuiltins := len(allowedBuiltins) > fewTools
		for _, name := range slices.Sorted(maps.Keys(allowedBuiltins)) {
			tool := allowedBuiltins[name]
			step.usable[name] = tool
			if deferBuiltins && (!coreTools[name] || name == "taste" && !t.tasteOn) {
				step.searchable[name] = tool
				step.deferredBuiltins = append(step.deferredBuiltins, name)
				continue
			}
			step.offered = append(step.offered, offeredTool(name, tool, a))
		}
		step.offered = append(step.offered, standingDefinition, charactersDefinition, memoryDefinition, askDefinition, planDefinition)
		// Past a handful, infrequent built-in and connected tools are found by search rather than all sent each step.
		manyOutside := len(t.outside) > fewTools
		if deferBuiltins || manyOutside {
			step.offered = append(step.offered, findDefinition)
		}
		for _, name := range slices.Sorted(maps.Keys(t.outside)) {
			step.usable[name] = t.outside[name]
			step.searchable[name] = t.outside[name]
			if !manyOutside {
				step.offered = append(step.offered, offeredTool(name, t.outside[name], a))
			}
		}
		for _, name := range t.found {
			_, theirs := t.outside[name]
			if tool, ok := step.searchable[name]; ok && (!theirs || manyOutside) {
				step.offered = append(step.offered, offeredTool(name, tool, a))
			}
		}
	}
	step.trimmed = trim(t.records, func(name string) bool { return s.Tools[name].Mutates || t.outside[name].Mutates })
	return step
}

// prompt is what a round sends the model of the thread from the message at start.
func (t *turnState) prompt(step turnStep, start int) []radiance.ChatMessage {
	history := []radiance.ChatMessage{t.system}
	if len(step.deferredBuiltins) > 0 {
		history[0].Content += "\nAdditional Studio tools available via find_tools: " + strings.Join(step.deferredBuiltins, ", ") + "."
	}
	now := t.live
	if start > 0 && t.summary != "" {
		now = earlier + t.summary + now
	}
	if t.model.Capabilities.Tools && len(step.offered) == 0 {
		now += lastRound
	}
	latest := 0
	// A call a stop or restart cut short has no saved result, so the model hears it didn't finish.
	var unanswered []string
	answer := func() {
		for _, id := range unanswered {
			history = append(history, radiance.ChatMessage{Role: "tool", ToolCallID: id, Content: `{"error":"Studio stopped before this tool call finished"}`})
		}
		unanswered = nil
	}
	for i, m := range t.records[start:] {
		if m.Role == "tool" {
			unanswered = slices.DeleteFunc(unanswered, func(id string) bool { return id == m.ToolCallID })
		} else {
			answer()
		}
		// A reply stopped before its first word has nothing for the model.
		if m.Role == "assistant" && m.Content == "" && len(m.Calls) == 0 {
			continue
		}
		// A nudge or a tool's pictures, which have no ID, are not the person's words.
		if m.Role == "user" && m.ID != 0 {
			latest = len(history)
		}
		history = append(history, step.trimmed[start+i])
		for _, call := range m.Calls {
			unanswered = append(unanswered, call.ID)
		}
	}
	answer()
	if now != "" {
		if latest > 0 {
			now = liveNote + now
		}
		history[latest].Content += now
	}
	return history
}

// fitted is what a round sends: what fits the model's context, from the newest messages back.
func (t *turnState) fitted(ctx context.Context, step turnStep, round int, held time.Time) ([]radiance.ChatMessage, error) {
	s := t.s
	start := 0
	if round > 0 && t.countedStart == 0 && !radiance.CloudModel(t.c.Model) && t.limit > 0 {
		if est, estErr := estimateTokens(t.prompt(step, 0), step.offered); estErr == nil && est*3/2 <= contextRoom(t.limit) {
			start = 0
		} else {
			t.countedStart = -1
		}
	}
	if round == 0 || t.countedStart != 0 || radiance.CloudModel(t.c.Model) || t.limit <= 0 {
		var err error
		start, err = fit(t.records, t.limit, func(start int) (int, error) {
			if radiance.CloudModel(t.c.Model) {
				return estimateTokens(t.prompt(step, start), step.offered)
			}
			return s.inputTokens(ctx, t.account, t.c, t.opening, held, t.prompt(step, start), step.offered)
		})
		if err != nil {
			s.conversations.Wait(t.account, t.c.ID, "")
			return nil, err
		}
		t.countedStart = start
	}
	// Messages left out for the first time are summarised, once a turn, so the model keeps their gist.
	if start > 0 && t.records[start].ID > t.summaryTo && !t.summarised {
		t.summarised = true
		s.conversations.Wait(t.account, t.c.ID, "Summarising earlier messages")
		t.summary, t.summaryTo = s.summarise(ctx, t.account, t.c, t.records, start, t.summary, t.summaryTo)
		s.conversations.Wait(t.account, t.c.ID, "")
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	if from := t.records[start].ID; from != t.contextFrom {
		t.contextFrom = from
		s.conversations.MarkContext(ctx, t.account, t.c.ID, from)
	}
	return t.prompt(step, start), nil
}

// reviewed introduces the images tools returned, which the model sees once; reviewedEarlier stands
// in for them afterwards.
const (
	reviewed        = "The images the tools returned, in order."
	reviewedEarlier = "The images the tools returned, which you have already seen."
)

// withhold is the person's latest message, or safety.ErrRefused when Studio refuses it; earlier
// ones it refused are kept from the model.
func withhold(records []wire.Message) (asked string, err error) {
	refused := false
	for i, m := range records {
		if m.Role != "user" {
			continue
		}
		if asked, refused = m.Content, safety.Refused(m.Content); refused {
			records[i].Content = "(Studio refused this message.)"
		}
	}
	if refused {
		return "", safety.ErrRefused
	}
	return asked, nil
}
