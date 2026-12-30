package provenance

import "strings"

// Origins are who asked for an item: Studio's composer and item actions, its chat, an MCP client,
// Dream, Compare, or a file brought in by upload, the share sheet, a URL, Civitai or Reddit.
var Origins = []string{"composer", "chat", "mcp", "dream", "compare", "upload", "share", "import", "civitai", "reddit"}

// OriginComposer is the origin of work Studio's own screens start.
const OriginComposer = "composer"

// FixDetail is the origin detail of a composer job that repairs a fault a person named in part of a
// picture: Fix This, then the fault. origins.ts reads it.
func FixDetail(fault string) string {
	if fault == "" {
		return "Fix This"
	}
	return "Fix This · " + fault
}

// UpgradeOrigin marks the job upgrading a liked draft. The queue treats it as Dream's work, while
// what it makes is the composer's, as the draft it came from. UpgradeJobSQL matches it.
var UpgradeOrigin = Origin{Kind: "dream", Ref: "draft"}

const UpgradeJobSQL = "(origin = 'dream' AND origin_ref = 'draft')"

// ImportedOrigins are every item brought in from outside Studio rather than generated here; it stays
// out of the default gallery unless asked for. UploadedOrigins are what the Uploads view lists: files
// uploaded, shared, or imported from a URL. The browser reads both from types.gen.ts.
var (
	ImportedOrigins = []string{"upload", "share", "import", "civitai", "reddit"}
	UploadedOrigins = []string{"upload", "share", "import"}
)

// ImportedSQL and UploadedSQL are those origins as SQL.
var ImportedSQL, UploadedSQL = originIn(ImportedOrigins), originIn(UploadedOrigins)

func originIn(origins []string) string {
	return "(origin IN ('" + strings.Join(origins, "','") + "'))"
}

// Actions are what made an item from its parent; empty for none.
var Actions = []string{"", "edit", "recreate", "animate", "extend", "upscale", "frame", "video-edit"}

// Origin names who asked for work: the origin, a reference within it (a conversation, a project, a
// comparison or a URL) and a name from outside Studio (an MCP client, a site or a subreddit).
type Origin struct {
	Kind, Ref, Detail string
}
