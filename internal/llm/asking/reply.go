package asking

import (
	"encoding/json"
	"errors"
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
