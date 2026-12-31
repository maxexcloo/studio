package naming

import (
	"context"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/wording"
)

// itemTask asks for a title by the rule captions written from a picture keep to.
const itemTask = `You title and describe a finished picture or video for a searchable media library from the prompt it was made from (the user message). Reply with JSON only, in this shape: {"title": "...", "caption": "...", "tags": ["..."]}.
` + seeing.TitleField + `
caption: one or two plain sentences on what it shows: subject, setting, composition, lighting and style.
tags: up to 15 short lowercase tags of one or two words each, for what it shows.
Leave out weights, model names and generation settings. Use American English spelling.`

// Item is a title, caption and tags for a finished picture or video from the prompt it was made from, which ask has
// a model write. It is asking.ErrUnusable without a caption, twice.
func Item(ctx context.Context, prompt string, ask func(context.Context, []radiance.ChatMessage) (string, error)) (d items.Description, err error) {
	messages := []radiance.ChatMessage{{Role: "system", Content: itemTask}, {Role: "user", Content: wording.Truncate(prompt, 1000)}}
	_, _, err = asking.Write(ctx, messages, ask, func(raw *seeing.Outline) string {
		var ok bool
		if d, ok = raw.Description(); !ok {
			return `Your reply had no "caption".`
		}
		return ""
	})
	return d, err
}
