package asking

import (
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
)

var codeFence = regexp.MustCompile("(?is)```(?:json)?\\s*\\n?(.*?)```")

// ReplyJSON reads the JSON object in a chat reply, stripping <think> blocks, Markdown fences and
// surrounding prose cleanly.
func ReplyJSON(reply string, target any) error {
	text := radiance.WithoutThinking(reply)
	var lastErr error
	for _, match := range codeFence.FindAllStringSubmatch(text, -1) {
		if err := extractJSONObject(match[1], target); err == nil {
			return nil
		} else if !errors.Is(err, errNoJSONObject) {
			lastErr = err
		}
	}
	if err := extractJSONObject(text, target); err == nil {
		return nil
	} else if !errors.Is(err, errNoJSONObject) || lastErr == nil {
		lastErr = err
	}
	return lastErr
}

var errNoJSONObject = errors.New("the reply holds no JSON object")

// extractJSONObject decodes the first balanced JSON object in text into target, skipping stray
// braces in surrounding prose.
func extractJSONObject(text string, target any) error {
	var lastErr error
	for offset := 0; offset < len(text); {
		rel := strings.IndexByte(text[offset:], '{')
		if rel < 0 {
			break
		}
		pos := offset + rel
		var raw json.RawMessage
		if err := json.NewDecoder(strings.NewReader(text[pos:])).Decode(&raw); err == nil && len(raw) > 0 && raw[0] == '{' {
			if err := json.Unmarshal(raw, target); err == nil {
				return nil
			} else {
				lastErr = err
			}
		} else if err != nil {
			lastErr = err
		}
		offset = pos + 1
	}
	if lastErr != nil {
		return lastErr
	}
	return errNoJSONObject
}

// fieldName is a field's name as Studio asks for one, which holds none of a reply's words.
var fieldName = regexp.MustCompile(`^[A-Za-z_]{1,40}:?$`)

// shape is how a reply is made up, for Studio's log and so without its words: the names of its JSON object's own
// fields in order, each as often as it comes, and whether the reply ends before the object does. An object after
// the first follows a "|", and a name that isn't like a field's is "?". Names stop where the JSON is broken.
func shape(reply string) (fields string, cutShort bool) {
	var objects []string
	for {
		at := strings.IndexByte(reply, '{')
		if at < 0 {
			return strings.Join(objects, " | "), false
		}
		reply = reply[at:]
		read := json.NewDecoder(strings.NewReader(reply))
		_, err := read.Token()
		var names []string
		for err == nil && read.More() {
			var name json.Token
			if name, err = read.Token(); err != nil {
				break
			}
			text, _ := name.(string)
			if !fieldName.MatchString(text) {
				text = "?"
			}
			names = append(names, text)
			var value json.RawMessage
			err = read.Decode(&value)
		}
		if err == nil {
			_, err = read.Token()
		}
		if len(names) > 0 {
			objects = append(objects, strings.Join(names, ","))
		}
		// Between fields the end of a reply is a fault in its JSON like any other, but for nothing being left.
		cutShort = err != nil && (errors.Is(err, io.ErrUnexpectedEOF) || strings.Trim(reply[read.InputOffset():], ", \t\r\n") == "")
		if cutShort || err != nil && len(names) > 0 {
			return strings.Join(objects, " | "), cutShort
		}
		if err != nil {
			reply = reply[1:]
			continue
		}
		reply = reply[read.InputOffset():]
	}
}
