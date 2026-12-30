package browse

import (
	"encoding/json"
	"html"
	"regexp"
	"strings"
)

var htmlTag = regexp.MustCompile(`<[^>]*>`)

// PlainText is Civitai's HTML description as one line of text.
func PlainText(description string) string {
	return strings.Join(strings.Fields(html.UnescapeString(htmlTag.ReplaceAllString(description, " "))), " ")
}

// marks are Civitai's HTML tags and the Markdown each becomes; any other tag is dropped.
var marks = []struct {
	tag *regexp.Regexp
	as  string
}{
	{regexp.MustCompile(`(?is)<a\s[^>]*href="(https?://[^"]*)"[^>]*>(.*?)</a>`), "[$2]($1)"},
	{regexp.MustCompile(`(?i)<h\d[^>]*>`), "\n\n### "},
	{regexp.MustCompile(`(?i)<li[^>]*>`), "\n- "},
	{regexp.MustCompile(`(?i)<br[^>]*>`), "\n"},
	{regexp.MustCompile(`(?i)</?(?:p|ul|ol|h\d|pre|blockquote)[^>]*>`), "\n\n"},
	{regexp.MustCompile(`(?i)\s*</?(?:strong|b)>\s*`), " ** "},
	{regexp.MustCompile(`(?i)\s*</?(?:em|i)>\s*`), " * "},
	{regexp.MustCompile(`(?i)</?code[^>]*>`), "`"},
}

// emphasis closes the gap a mark leaves inside its own pair: " ** bold ** " reads "**bold**".
var emphasis = regexp.MustCompile(`(\*{1,2}) ([^*\n]+?) (\*{1,2})`)

// markdown is Civitai's HTML description as Markdown: its paragraphs, headings, lists, links and emphasis.
func markdown(description string) string {
	for _, m := range marks {
		description = m.tag.ReplaceAllString(description, m.as)
	}
	description = emphasis.ReplaceAllString(html.UnescapeString(htmlTag.ReplaceAllString(description, "")), "$1$2$3")
	blocks := []string{}
	for block := range strings.SplitSeq(description, "\n\n") {
		lines := []string{}
		for line := range strings.SplitSeq(block, "\n") {
			if text := strings.Join(strings.Fields(line), " "); text != "" {
				lines = append(lines, text)
			}
		}
		if len(lines) > 0 {
			blocks = append(blocks, strings.Join(lines, "\n"))
		}
	}
	return strings.Join(blocks, "\n\n")
}

func Truncate(text string, n int) string {
	if r := []rune(text); len(r) > n {
		return string(r[:n]) + "…"
	}
	return text
}

// Licence says, in a line, the terms Civitai lists that limit a model's use.
func Licence(m Model) string {
	terms := []string{}
	if m.AllowNoCredit != nil && !*m.AllowNoCredit {
		terms = append(terms, "Credit Required")
	}
	if noCommercial(m.AllowCommercialUse) {
		terms = append(terms, "No Commercial Use")
	}
	if m.AllowDerivatives != nil && !*m.AllowDerivatives {
		terms = append(terms, "No Derivatives")
	}
	if m.AllowDifferentLicense != nil && !*m.AllowDifferentLicense {
		terms = append(terms, "Same Licence")
	}
	return strings.Join(terms, " · ")
}

// noCommercial reads Civitai's commercial-use term, a list of uses (empty or "None" for none) or,
// on older models, a switch.
func noCommercial(raw json.RawMessage) bool {
	var uses []string
	if json.Unmarshal(raw, &uses) == nil {
		return string(raw) == "[]" || len(uses) == 1 && strings.EqualFold(uses[0], "None")
	}
	var allowed bool
	return json.Unmarshal(raw, &allowed) == nil && !allowed
}
