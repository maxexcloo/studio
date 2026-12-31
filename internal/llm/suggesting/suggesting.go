// Package suggesting comes up with what to do next: the changes and motion a menu offers for an item or a draft, the
// messages a person might send next in a chat, a project's words, the projects and edits Dream proposes (Briefs), and
// which LoRAs or which template suit a prompt.
//
// Callers look up what a writer should know (the item, what menus lately offered, the person's taste, the LoRAs there
// are) and hand it over as plain values, then keep what comes back.
package suggesting

import (
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Writer is the text model that suggests, for the account that asked.
type Writer struct {
	Texts   choosing.Writers
	Account accounts.Account
	Model   string
}
