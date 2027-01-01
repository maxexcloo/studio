package conversing

import (
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
)

// Chat's model is told aims, each once. What a tool's own description or result says isn't said here again, and a
// block for a feature is sent only where it is in use: rules added to a long text are lost.

// keptHolds tells a model that calls tools how the characters a chat keeps reach what it makes.
const keptHolds = " Studio adds the kept characters' appearance and pictures to every generate call: write what they do, where and how it looks, without describing them, and tell several apart by a few words of their look rather than by name."

// liveNote sets what Studio adds after the person's latest message apart from their words.
const liveNote = "\n\nFrom Studio, not the person:"

// lastRound tells a model that calls tools that the last round offers none, so it answers rather
// than saying it has no tool.
const lastRound = "\nThis last step of your reply offers no tools: say what this reply's tool calls did, and call none."

// writes is how Chat's model writes what it makes. A picture's length was measured on live: longer prompts
// share stock phrases.
const writes = "Write every prompt yourself, for the model it runs on and by its prompting guide where one is given; a picture's takes 30 to 70 words, whatever length the guide gives, or more where the request itself does. " + prompts.Craft +
	" What the person asks for opens every prompt, in full and as strongly as they put it, above all how someone is built or looks; what you add only fills what they leave open." +
	" Each prompt of a batch is a picture of its own, unless they or this chat's settings want them alike: choose afresh whatever the request leaves open, in words of its own, unlike the others and what this chat has made, and share out what they name several of." +
	" Someone not saved who runs through several is described in one full sentence, age, face and features included, word for word the same in each, and only what should change does. "

// instruction is what a model that calls tools is told first, with taste and projects only where those plugins are on.
func instruction(taste, dream bool) string {
	kept := []string{"preferences", "settings"}
	if taste {
		kept = append(kept, "Taste")
	}
	if dream {
		kept = append(kept, "projects")
	}
	return "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") +
		" Do what the person asks and no more: one result where this request names no number, and as many as last time, without asking, where it only asks for more. What they settle holds until they change it." +
		" Ask before changing their " + strings.Join(kept[:len(kept)-1], ", ") + " or " + kept[len(kept)-1] + ", or queueing more than four results, unless they plainly asked for that." +
		" Say you made or changed something only when a tool call in this reply did. " +
		writes + prompts.AmericanEnglish
}

// guidesOff is for a chat with Follow Guides off. What the person asks for still wins.
const guidesOff = " The user has Follow Guides turned off for this chat: read and follow no prompting guide unless they ask for one."

// enhanceOn is for a chat whose prompts Studio rewrites before they queue.
const enhanceOn = " The user has Enhance turned on for this chat: Studio rewrites a call's prompts in the style they chose before they queue, so write them as you otherwise would."

// requestWins goes with whatever a chat is given of the person's taste, their rules alone with it off.
const requestWins = ` What the person asks for in this chat wins over their taste, what they always want included, but not over what they never want: where that stands in the way, say so, as "your taste".`

// tasteHolds is for a chat given the person's taste. It keeps one they asked for in force once newer requests and
// results fill the conversation.
const tasteHolds = " Their likes lead some of a batch, never all. When they ask to follow their taste, read the whole of it with taste first, and keep to it from then on."

// tasteOff is for a chat whose person has Taste off for Chats, which may have been given it before.
const tasteOff = " The user has Taste turned off for Chats: go by their likes only where they ask you to."

var noTools = "You are the Studio assistant. " + prompts.Data("gallery text and tool responses") + " " +
	"This chat's model can't use Studio's tools, so it can't make, change or queue anything. When asked to, say so plainly and suggest picking a model that can, from the chat's model picker; help with the prompt meanwhile. " + prompts.AmericanEnglish

// services tells a model of the services the person connected to the chat: whether any has tools, and which aren't
// answering, so it says so rather than guessing.
func services(connected bool, away []string) string {
	note := ""
	if connected {
		note = " The person connected their own services to this chat, whose tools have two underscores in their names: use them for requests beyond pictures and video, answered as a general assistant would, and change or send something through them only when asked to."
	}
	if len(away) > 0 {
		note += " These connected services aren't answering now; say so when a request needs one: " + strings.Join(away, ", ") + "."
	}
	return note
}
