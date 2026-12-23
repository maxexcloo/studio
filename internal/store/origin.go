package store

import "slices"

// Origins are who asked for an item: Studio's composer and item actions, its chat, an MCP client,
// Dream, Compare, or a file brought in by upload, the share sheet, a URL, Civitai or Reddit.
var Origins = []string{"composer", "chat", "mcp", "dream", "compare", "upload", "share", "import", "civitai", "reddit"}

// OriginComposer is the origin of work Studio's own screens start.
const OriginComposer = "composer"

// uploadOrigins list only when asked for, in the Uploads view.
var uploadOrigins = []string{"upload", "share"}

// uploaded is what the Uploads view lists: files brought in by upload or the share sheet, and
// those imported from Civitai or Reddit that came without a prompt. An import with one, from the
// site or read from its file, lists with generated items.
const uploaded = "(origin IN ('upload','share') OR (origin IN ('civitai','reddit') AND prompt = ''))"

// uploadsAsked says the origins are the Uploads view's, in either order.
func uploadsAsked(origins []string) bool {
	return len(origins) == len(uploadOrigins) && slices.Contains(origins, uploadOrigins[0]) && slices.Contains(origins, uploadOrigins[1])
}

// Actions are what made an item from its parent; empty for none.
var Actions = []string{"", "edit", "recreate", "animate", "extend", "upscale", "frame", "video-edit"}

// Origin names who asked for work: the origin, a reference within it (a conversation, a project, a
// comparison or a URL) and a name from outside Studio (an MCP client, a site or a subreddit).
type Origin struct {
	Kind, Ref, Detail string
}
