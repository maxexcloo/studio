package calls

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
)

// Tidied tidies a call: "model" becomes the models generate takes, and where the
// assistant gave no count it makes one result rather than the account's Image Count or the item's own.
func Tidied(name string, raw json.RawMessage) json.RawMessage {
	var args map[string]json.RawMessage
	if json.Unmarshal(raw, &args) != nil || args == nil {
		return raw
	}
	if name == "generate" {
		delete(args, "repeat")
		delete(args, "scenes")
		// Some models write "model", as one ID or a list, however often the tool refuses it.
		if _, named := args["models"]; !named {
			var one string
			var many []string
			switch {
			case json.Unmarshal(args["model"], &one) == nil && one != "":
				args["models"], _ = json.Marshal([]string{one})
				delete(args, "model")
			case json.Unmarshal(args["model"], &many) == nil:
				if len(many) > 0 {
					args["models"] = args["model"]
				}
				delete(args, "model")
			}
		}
		// Some write no LoRAs as a word rather than leaving them out.
		var loras string
		if json.Unmarshal(args["loras"], &loras) == nil && (loras == "" || strings.EqualFold(loras, "none")) {
			delete(args, "loras")
		}
	}
	if _, ok := args["count"]; !ok && slices.Contains([]string{"edit", "generate", "reuse"}, name) {
		args["count"] = json.RawMessage("1")
	}
	out, err := json.Marshal(args)
	if err != nil {
		return raw
	}
	return out
}

// chatArguments are what Chat says of generate's arguments in place of the tool's own words, in the
// order it offers them, last of all: repeat and scenes, which only Chat reads, and those that keep
// each prompt apart and let it queue as it is written.
var chatArguments = []struct{ name, schema, description string }{
	{"characters", "", "Saved characters the results show, by name, whose appearance and pictures Studio adds. Omit for those this chat keeps, if any; [] for none."},
	{"count", "", "Copies of each prompt on each model, so a call makes prompts × models × count results. For several different images pass one prompt each and count 1; a higher count only when this request asks for copies of the same image. Never copy a count from an earlier call."},
	{"repeat", `{"type":"boolean"}`, "True only when the user asks for the same prompt again; otherwise Studio rewrites any prompt that repeats an earlier one of the chat."},
	{"scenes", `{"type":"integer","minimum":1,"maximum":100}`, "For new pictures whose scene the person leaves open, a single one included: exactly as many as they ask for, always with prompt, and no prompts. Studio then writes each scene's prompt on its own, from an idea of its own. Write prompts yourself instead when the person describes the scenes."},
	{"prompt", "", "With scenes: brief, and only what the user explicitly set for every picture, in their own words, with anything they want kept out; never empty. Leave out whatever they left open, such as props, staging, outfits, setting, framing, camera or medium, and never copy wording from their taste: each scene's writer settles these and is given the taste and rules that apply. Without scenes: one finished, standalone prompt (never referring to earlier prompts or turns)."},
	{"total", "", "With prompts: how many images they make in all, counting other calls for the same request. Give it after every other argument and before prompts."},
	{"prompts", "", "Several distinct, standalone prompts, always the last argument: each starts as soon as you finish writing it."},
}

// chatSchema is generate's schema as Chat offers it, with chatArguments after its other arguments,
// which keep their order.
func chatSchema(schema json.RawMessage) json.RawMessage {
	var s map[string]json.RawMessage
	if json.Unmarshal(schema, &s) != nil {
		return schema
	}
	names, properties := ordered(s["properties"])
	if names == nil {
		return schema
	}
	for _, own := range chatArguments {
		property, ok := properties[own.name]
		if !ok {
			if own.schema == "" {
				continue
			}
			property = json.RawMessage(own.schema)
		}
		if own.description != "" {
			var fields map[string]json.RawMessage
			if json.Unmarshal(property, &fields) != nil {
				return schema
			}
			fields["description"], _ = json.Marshal(own.description)
			property, _ = json.Marshal(fields)
		}
		properties[own.name] = property
		names = append(slices.DeleteFunc(names, func(name string) bool { return name == own.name }), own.name)
	}
	var b bytes.Buffer
	for i, name := range names {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := json.Marshal(name)
		b.Write(key)
		b.WriteByte(':')
		b.Write(properties[name])
	}
	s["properties"] = json.RawMessage("{" + b.String() + "}")
	out, err := json.Marshal(s)
	if err != nil {
		return schema
	}
	return out
}

// ordered reads a JSON object's values with its names in the order written, or nil for anything else.
func ordered(object json.RawMessage) ([]string, map[string]json.RawMessage) {
	var values map[string]json.RawMessage
	if json.Unmarshal(object, &values) != nil {
		return nil, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(object))
	_, _ = decoder.Token()
	var names []string
	for decoder.More() {
		token, _ := decoder.Token()
		name, _ := token.(string)
		var value json.RawMessage
		if decoder.Decode(&value) != nil {
			return nil, nil
		}
		names = append(names, name)
	}
	return names, values
}
