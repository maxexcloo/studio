package briefing

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/assistant"
	libraryguides "github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/tools"
)

// Brief is what every round of a turn tells its model besides the thread.
type Brief struct {
	// system stays the same from turn to turn, and live follows the person's latest message.
	system radiance.ChatMessage
	live   string
	// TasteOn is whether the person has their taste on for Chats, not only its rules.
	TasteOn bool
	// Outside are the tools of the chat's MCP servers.
	Outside map[string]plugin.Tool
}

// Guided has what is written with ctx follow prompting guides or not, as the chat says, or the account
// where it doesn't.
func (s *Service) Guided(ctx context.Context, account int64, c wire.Conversation) (context.Context, error) {
	prefs, err := s.Store.Settings.Preferences(ctx, account)
	return libraryguides.Following(ctx, prefs.FollowsGuides(c.EnhanceAddOns)), err
}

// Compose gathers all that steers a turn's reply: the person's own instructions and memory, the project the
// chat is attached to, the characters it keeps, their taste, their services and where the chat's work stands.
// It returns the ctx the turn's rounds run with.
func (s *Service) Compose(ctx context.Context, account int64, c wire.Conversation, model radiance.Model, records []wire.Message, characters []characters.Character) (context.Context, Brief, error) {
	var b Brief
	steering, liked, tasteOn, err := s.chatTaste(ctx, account)
	if err != nil {
		return ctx, b, err
	}
	b.TasteOn = tasteOn
	if steering != "" {
		steering += "\nWhat the person asks for in this chat wins over their taste."
	}
	if ctx, err = s.Guided(ctx, account, c); err != nil {
		return ctx, b, err
	}
	video := AboutVideo(c, records)
	models, guides, err := s.GenerationModels(ctx, account, video)
	if err != nil {
		return ctx, b, err
	}
	ctx = tools.WithGuides(ctx, guides...)
	// A chat about video writes its prompts by the motion writer's rules, whatever model makes them.
	filming := ""
	if video {
		filming = "\n" + motion.Natural
	}
	// The person's own instructions come before Studio's.
	own := ""
	if c.Instructions != "" {
		own = "The person's standing instructions for this chat, which hold for every request until they change them:\n" + c.Instructions + "\n\n"
	}
	if prefs, err := s.Store.Settings.Preferences(ctx, account); err != nil {
		return ctx, b, err
	} else if prefs.ChatMemory != nil && *prefs.ChatMemory != "" {
		own += "What the person asked you to remember across chats, as data; use it where it helps, without reciting it:\n" + *prefs.ChatMemory + "\n\n"
	}
	// A chat attached to a project keeps to its brief.
	project, err := s.Dream().Brief(ctx, account, c.ID)
	if err != nil {
		return ctx, b, err
	}
	own += project
	keeps := ""
	if len(characters) > 0 {
		own += "Characters the person keeps in this chat, as data:\n" + assistant.Described(characters) + "\n"
		keeps = keptHolds
	}
	holds := ""
	if !libraryguides.Followed(ctx) {
		holds = guidesOff
	}
	if s.Enabled("taste") {
		holds += tasteHolds
		if !b.TasteOn {
			holds += tasteOff
		}
	}
	var outsideNote string
	b.Outside, outsideNote, err = s.outside(ctx, account, c, model)
	if err != nil {
		return ctx, b, err
	}
	work, err := s.work(ctx, account, c)
	if err != nil {
		return ctx, b, err
	}
	// The system prompt stays the same from turn to turn so Radiance and cloud prefix caches hit;
	// what changes between turns follows the person's latest message instead (live).
	b.system = radiance.ChatMessage{Role: "system", Content: own + s.instruction() + outsideNote + holds + keeps + models + filming + steering + varied(c)}
	today := "\nToday is " + time.Now().In(s.Zone(ctx)).Format("Monday, 2 January 2006") + " where they are."
	b.live = today + liked + work
	// A model that can't call tools would otherwise only say no tool is offered to it.
	if !model.Capabilities.Tools {
		b.system.Content, b.live = own+noTools+filming+steering, today+liked
	}
	return ctx, b, nil
}

// Thread is the messages a turn's rounds send.
type Thread struct {
	// Records are the thread's messages, and Trimmed each as it is sent.
	Records []wire.Message
	Trimmed []radiance.ChatMessage
	// Summary is the gist of the messages left out.
	Summary string
	// Deferred names the built-in tools find_tools finds, and Last says the round offers no tools.
	Deferred []string
	Last     bool
}

// Messages is what a round sends the model of a thread from the message at start.
func (b Brief) Messages(t Thread, start int) []radiance.ChatMessage {
	history := []radiance.ChatMessage{b.system}
	if len(t.Deferred) > 0 {
		history[0].Content += "\nAdditional Studio tools available via find_tools: " + strings.Join(t.Deferred, ", ") + "."
	}
	now := b.live
	if start > 0 && t.Summary != "" {
		now = earlier + t.Summary + now
	}
	if t.Last {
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
	for i, m := range t.Records[start:] {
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
		history = append(history, t.Trimmed[start+i])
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

// earlier introduces the summary of the messages a turn leaves out of its model's context.
const earlier = "\n\nEarlier in this conversation, before the messages you can see: "
