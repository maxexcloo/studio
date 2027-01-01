package conversing

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/radiance"
)

// About is all that steers a chat's replies besides its thread.
type About struct {
	// Instructions are the person's standing ones for the chat, Memory what they asked Studio to remember across
	// chats, and Project the brief of the project the chat is attached to.
	Instructions, Memory, Project string
	// Characters lists those the chat keeps, with how they look.
	Characters string
	// Unguided is a chat that follows no prompting guides, and Enhanced one whose prompts Studio rewrites.
	Unguided, Enhanced bool
	// Taste and Dream are whether those plugins are on.
	Taste, Dream bool
	// Steering is what a chat is told of the person's taste, Liked the part of it drawn for this reply and TasteOn
	// whether they have it on for Chats, without which only its rules are told.
	Steering, Liked string
	TasteOn         bool
	// Services is whether services the person connected have tools for the chat, and Away those that don't answer.
	Services bool
	Away     []string
	// Models is what the chat is told of the models its work starts on (Starts), and Video whether it is about video.
	Models string
	Video  bool
	// Variety is how unlike one another the chat's prompts are.
	Variety string
	// Work is where what the chat queued stands (Stands), and Made what that made.
	Work string
	Made []Made
	// Tools is whether the model can call any.
	Tools bool
}

// Brief is what every round of a turn tells its model besides the thread.
type Brief struct {
	// system stays the same from turn to turn, and live follows the person's latest message.
	system radiance.ChatMessage
	live   string
	// made is what the chat has made, a line for each job.
	made []Made
}

// Brief words all that steers a reply for its model.
func (a About) Brief() Brief {
	// A chat about video writes the prompts of the clips it starts from words alone, whatever model makes them.
	filming := ""
	if a.Video {
		filming = "\n" + motion.Alive
	}
	// The person's own instructions come before Studio's.
	own := ""
	if a.Instructions != "" {
		own = "The person's standing instructions for this chat, which hold for every request until they change them:\n" + a.Instructions + "\n\n"
	}
	if a.Memory != "" {
		own += "What the person asked you to remember across chats, as data; use it where it helps, without reciting it:\n" + a.Memory + "\n\n"
	}
	// A chat attached to a project keeps to its brief.
	own += a.Project
	keeps := ""
	if a.Characters != "" {
		own += "Characters the person keeps in this chat, as data:\n" + a.Characters + "\n"
		keeps = keptHolds
	}
	holds := ""
	if a.Unguided {
		holds = guidesOff
	}
	if a.Enhanced {
		holds += enhanceOn
	}
	wins := ""
	if a.Steering != "" || a.Liked != "" {
		wins = requestWins
	}
	switch {
	case !a.Taste:
	case !a.TasteOn:
		holds += tasteOff
	case wins != "":
		holds += tasteHolds
	}
	// The system prompt stays the same from turn to turn so Radiance and cloud prefix caches hit;
	// what changes between turns follows the person's latest message instead (live).
	b := Brief{live: a.Liked + a.Work, made: a.Made}
	b.system = radiance.ChatMessage{Role: "system", Content: own + instruction(a.Taste, a.Dream) + services(a.Services, a.Away) + holds + keeps + a.Models + filming + a.Steering + wins + asking.Variety[a.Variety]}
	// A model that can't call tools would otherwise only say no tool is offered to it.
	if !a.Tools {
		b.system.Content, b.live = own+noTools+filming+a.Steering+wins, a.Liked
	}
	return b
}

// Thread is the messages a turn's rounds send.
type Thread struct {
	// Records are the thread's messages, and Trimmed each as Level sends it.
	Records []Message
	Trimmed []radiance.ChatMessage
	Level   Level
	// Summary is the gist of the messages left out, and Said what the person's say word for word, of
	// which at most Room characters are sent. What the chat made takes at most half as many. 0 is for a
	// model whose room isn't known.
	Summary string
	Said    Said
	Room    int
	// Deferred names the built-in tools find_tools finds, and Last says the round offers no tools.
	Deferred []string
	Last     bool
}

// Messages is what a round sends the model of a thread, from the message at start.
func (b Brief) Messages(t Thread, start int) []radiance.ChatMessage {
	history := []radiance.ChatMessage{b.system}
	if len(t.Deferred) > 0 {
		history[0].Content += "\nAdditional Studio tools available via find_tools: " + strings.Join(t.Deferred, ", ") + "."
	}
	now := b.live
	if made := shown(b.made, t.Level == Whole, t.Trimmed[start:], t.Room/2); made != "" {
		now = made + now
	}
	if start > 0 {
		now = theirWords(t.Records[:start], t.Said, t.Room) + now
		if t.Summary != "" {
			now = earlier + t.Summary + now
		}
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
		sent := t.Trimmed[start+i]
		if sent.Role == "" {
			continue
		}
		if m.Role == "tool" {
			unanswered = slices.DeleteFunc(unanswered, func(id string) bool { return id == m.ToolCallID })
		} else {
			answer()
		}
		// A reply stopped before its first word has nothing for the model.
		if m.Role == "assistant" && sent.Content == "" && len(sent.Calls) == 0 {
			continue
		}
		// A nudge or a tool's pictures, which have no ID, are not the person's words.
		if m.Role == "user" && m.ID != 0 {
			latest = len(history)
		}
		history = append(history, sent)
		for _, call := range sent.Calls {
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
