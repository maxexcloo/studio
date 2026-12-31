package mediafiles

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type services struct{ plugin.Services }

// Tools are the one that imports from a link; upload and upload_link, for a client's own files, are MCP's.
func Tools(on plugin.Services) map[string]plugin.Tool {
	return map[string]plugin.Tool{"import": importTool(services{on})}
}

// importTool offers a Reddit post's link only while Reddit runs, which reads the post.
func importTool(s services) plugin.Tool {
	link, saves := "A public link to an image or video.", "Save an image or video from a public link into the user's gallery as an import."
	if s.On("reddit") {
		link = "A public link to an image or video, or to a Reddit post, whose images and videos all import."
		saves = "Save an image or video from a public link, or every image and video of a Reddit post, into the user's gallery as imports."
	}
	return plugin.Tool{Title: "Import", Mutates: true, Call: s.importURL, Description: saves,
		InputSchema: plugin.Schema(`"url":{"type":"string","description":"`+link+`"}`, `"url"`)}
}

func (s services) importURL(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		URL string `json:"url"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if s.Posts != nil && s.Posts.Import != nil {
		items, post, err := s.Posts.Import(ctx, a, args.URL)
		if post {
			if err != nil && len(items) == 0 {
				return nil, plugin.ToolError{Message: err.Error()}
			}
			links := make([]any, len(items))
			for i, item := range items {
				links[i] = plugin.MediaLinks(item)
			}
			result := map[string]any{"items": links}
			if err != nil {
				result["failed"] = err.Error()
			}
			return result, nil
		}
	}
	item, err := s.Media.ImportURL(ctx, a.ID, args.URL)
	if refused, ok := errors.AsType[media.ImportError](err); ok {
		return nil, plugin.ToolError{Message: refused.Message}
	}
	return plugin.MediaLinks(item), err
}
