package briefing

import (
	"strings"

	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
)

// keptHolds tells a model that calls tools how the characters a chat keeps reach what it makes.
const keptHolds = " Studio itself adds the kept characters' appearance and pictures to every generate call, so write prompts of what they do, where and how it looks, without describing them again, and tell several apart by a few words of their look rather than by name. " +
	"What the person asks for in a request wins: pass generate's characters as [] for a result without them, or name those it shows."

// liveNote sets what Studio adds after the person's latest message apart from their words.
const liveNote = "\n\nFrom Studio, not the person:"

// lastRound tells a model that calls tools that the last round offers none, so it answers rather
// than saying it has no tool.
const lastRound = "\nThis last step of your reply offers no tools: say what this reply's tool calls did, and call none."

func (s *Service) instruction() string {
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

// openScenes has a reply leave open scenes to Studio's writers, a call each with an idea of its own
// chosen first, as a chat's model left to itself writes the same few.
const openScenes = "\nWhere the person leaves a new picture's scene open, even for one picture, call generate with scenes, as many as they ask for; write prompts yourself only for scenes they describe.\n"

// varied is the chat's Variety for its writer and, unless it is low, what follows each message: who
// writes open scenes. They come apart, as the system prompt stays the same across turns for prefix
// caching.
func varied(c wire.Conversation) (text, choices string) {
	if c.Variety == "low" {
		return radiance.Variety["low"], ""
	}
	return radiance.Variety[c.Variety], openScenes
}
