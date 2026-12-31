package ideas

import (
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
)

// Standing trims a written prompt and says why it can't stand on its own, or "": it is empty, refers to another or
// names what their taste never includes.
func Standing(prompt *string, never []string) string {
	*prompt = strings.TrimSpace(*prompt)
	switch found := prompts.RefersBack(*prompt); {
	case *prompt == "":
		return "Your reply had no prompt."
	case found != "":
		return `Your prompt refers to another prompt ("` + found + `"); write it to stand on its own.`
	case taste.Excluded(*prompt, never):
		return "Your prompt includes something their taste says never to include."
	}
	return ""
}
