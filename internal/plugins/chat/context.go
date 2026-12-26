package chat

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/radiance"
)

// contextRoom is the token budget left for prompt+history after reserving room for the reply.
func contextRoom(limit int) int {
	return limit - min(limit/4, 8192)
}

// fit returns where in messages, oldest first, a turn should start so they fit a model's context
// of limit tokens with room left for the reply. It drops whole turns, from a saved user message,
// oldest first, and always keeps the newest; a limit of 0 (unknown) keeps all. count returns the
// prompt's tokens when it starts at an index; a prompt Radiance refuses as too long doesn't fit.
func fit(messages []Message, limit int, count func(start int) (int, error)) (int, error) {
	if limit <= 0 {
		return 0, nil
	}
	var cuts []int
	for i, m := range messages {
		if m.Role == "user" && m.ID != 0 {
			cuts = append(cuts, i)
		}
	}
	if len(cuts) == 0 {
		return 0, nil
	}
	// The reply runs uncapped, so a quarter of the context, up to 8,192 tokens, stays free for it.
	room := contextRoom(limit)
	// Most conversations fit whole; probing the start first avoids log2(turns) round trips.
	fits := func(start int) (bool, error) {
		tokens, err := count(start)
		if refused, ok := errors.AsType[*radiance.HTTPError](err); err != nil && (!ok || refused.Status != http.StatusBadRequest) {
			return false, err
		}
		return err == nil && tokens <= room, nil
	}
	if len(cuts) == 1 {
		if _, err := fits(cuts[0]); err != nil {
			return 0, err
		}
		return cuts[0], nil
	}
	if ok, err := fits(cuts[0]); err != nil || ok {
		return cuts[0], err
	}
	// Later starts send fewer tokens, so the earliest that fits is found by halving.
	low, high := 1, len(cuts)-1
	for low < high {
		middle := (low + high) / 2
		ok, err := fits(cuts[middle])
		if err != nil {
			return 0, err
		}
		if ok {
			high = middle
		} else {
			low = middle + 1
		}
	}
	return cuts[low], nil
}

// estimateTokens guesses a prompt's tokens as a quarter of its characters, for a cloud model,
// whose gateway doesn't count them, with imageTokens for each image and a file as its bytes.
func estimateTokens(messages []radiance.ChatMessage, tools []radiance.ChatTool) (int, error) {
	raw, err := json.Marshal(struct {
		Messages []radiance.ChatMessage
		Tools    []radiance.ChatTool
	}{messages, tools})
	tokens := len(raw) / 4
	for _, m := range messages {
		tokens += len(m.Images) * imageTokens
		for _, f := range m.Files {
			tokens += len(f.Data) / 4
		}
	}
	return tokens, err
}

// imageTokens is about what a vision model spends reading a detailed image.
const imageTokens = 1500
