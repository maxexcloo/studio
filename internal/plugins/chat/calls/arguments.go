package calls

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/tools"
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
		delete(args, "same_person")
		delete(args, "total")
		// An argument Chat once had, which a call kept from then may still give.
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
// order it offers them, last of all: repeat, same_person and total, which only Chat reads, and those that keep
// each prompt apart and let it queue as it is written.
var chatArguments = []struct{ name, schema, description string }{
	{"enhance", "", "Only when the user asks for it in this request, as this chat's settings already say how its prompts are enhanced: off runs them word for word; guides only adapts their form to each model's prompting guide; or " + tools.ImproveStyles + ", which rewrites the call's prompts together."},
	{"characters", "", "Saved characters the results show, by name, whose appearance and pictures Studio adds. Omit for those this chat keeps, if any; [] for none."},
	{"count", "", "Copies of each prompt on each model, so a call makes prompts × models × count results. For several different images pass one prompt each and count 1; a higher count only when this request asks for copies of the same image. Never copy a count from an earlier call."},
	{"repeat", `{"type":"boolean"}`, "True only when the user asks for the same prompt again; otherwise Studio rewrites any prompt that repeats an earlier one of the chat."},
	{"same_person", `{"type":"boolean"}`, "True when one person who isn't saved runs through all the prompts. Studio gives the first picture to the rest as their reference, so it shows that person alone, face plain to see. Further calls for them take the same title."},
	{"prompt", "", "For one picture: a finished, standalone prompt (never referring to earlier prompts or turns). Several pictures go together in prompts, never in a call each."},
	{"total", `{"type":"integer","minimum":1}`, "With prompts: how many images they make in all, counting other calls for the same request, which take the same title. Give it after every other argument and before prompts."},
	{"prompts", "", "Several distinct, standalone prompts, at most 20 a call, always the last argument: each starts as soon as you finish writing it."},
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
	s["properties"] = object(names, properties)
	out, err := json.Marshal(s)
	if err != nil {
		return schema
	}
	return out
}

// object is a JSON object of the values named, in that order.
func object(names []string, values map[string]json.RawMessage) json.RawMessage {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, name := range names {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := json.Marshal(name)
		b.Write(key)
		b.WriteByte(':')
		b.Write(values[name])
	}
	b.WriteByte('}')
	return b.Bytes()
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
