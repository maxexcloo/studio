package store

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// placeholderTitle is a title for an item that came without one: a short one from its prompt, else
// what it is and where it came from. It is marked as written, so a better one replaces it.
func placeholderTitle(kind, prompt, origin, detail string) string {
	if title := promptTitle(prompt); title != "" {
		return title
	}
	what := map[string]string{"video": "Video", "audio": "Audio"}[kind]
	what = cmp.Or(what, "Image")
	switch origin {
	case "upload":
		return "Uploaded " + what
	case "share":
		return "Shared " + what
	case "civitai":
		return what + " from Civitai"
	case "reddit":
		return what + " from " + cmp.Or(detail, "Reddit")
	case "import":
		return what + " from " + cmp.Or(detail, "the Web")
	case "chat", "mcp", "dream", "compare":
		return what + " from " + map[string]string{"chat": "Chat", "mcp": cmp.Or(detail, "MCP"), "dream": "Dream", "compare": "Compare"}[origin]
	}
	return what
}

var (
	// reference is a prompt's pointer to an input, such as <Picture 1> or @image1, which marks a
	// sentence as instructions to the model rather than what it shows.
	reference = regexp.MustCompile(`(?i)<(?:picture|image|video|audio|ref)[^>]*>|@(?:image|video|audio)\d`)
	// markup is what a prompt holds for the model alone: tags, shot markers, weights and emphasis.
	markup = regexp.MustCompile(`<[^>]*>|\[[^\]]*\]|:\s*-?\d+(?:\.\d+)?\s*\)|[(){}]|\bBREAK\b`)
	// fieldName is a leading field name, such as "Prompt:" or "integrated_multimodal_description:".
	fieldName = regexp.MustCompile(`^[\pL_][\pL\pN_-]*(?: [\pL\pN_-]+)?:\s+`)
	// quality is a stacked quality or rating tag that says nothing of the subject.
	quality = regexp.MustCompile(`(?i)^(?:score_\d+(?:_up)?|rating_\w+|source_\w+|masterpiece|(?:best|high|amazing|top|absurd) quality|very aesthetic|aesthetic|absurdres|highres|(?:ultra|highly|very|extremely) detailed|8k|4k|uhd|hdr|raw photo|newest|photorealistic|hyper-?realistic)$`)
	// framing is how a prose prompt starts before naming its subject.
	framing  = regexp.MustCompile(`(?i)^(?:(?:a|an|the)\s+)?(?:(?:cinematic|realistic|professional)\s+)?(?:photo|photograph|picture|image|video|shot|render|rendering|painting|illustration|clip)\s+of\s+(?:(?:a|an|the)\s+)?|^(?:a|an|the)\s+`)
	sentence = regexp.MustCompile(`[.;!?]\s+|\n+`)
)

// small words stay lowercase inside a title.
var small = map[string]bool{"a": true, "an": true, "and": true, "as": true, "at": true, "by": true, "for": true, "from": true,
	"in": true, "into": true, "of": true, "on": true, "or": true, "the": true, "to": true, "with": true}

// promptTitle is a Title Case title of up to six words from the first sentence of prompt that says
// what it shows, leaving out references to inputs, field names, markup and quality tags.
func promptTitle(prompt string) string {
	for _, part := range sentence.Split(prompt, -1) {
		if reference.MatchString(part) {
			continue
		}
		part = markup.ReplaceAllString(fieldName.ReplaceAllString(strings.TrimSpace(part), ""), " ")
		var words []string
		for _, segment := range strings.Split(part, ",") {
			segment = strings.Join(strings.Fields(segment), " ")
			if segment == "" || quality.MatchString(segment) {
				continue
			}
			words = strings.Fields(framing.ReplaceAllString(segment, ""))
			if len(words) > 1 {
				break
			}
		}
		if len(words) == 0 {
			continue
		}
		words = words[:min(len(words), 6)]
		for len(words) > 1 && small[strings.ToLower(words[len(words)-1])] {
			words = words[:len(words)-1]
		}
		for i, word := range words {
			words[i] = titleWord(word, i == 0)
		}
		return truncateTitle(strings.Join(words, " "))
	}
	return ""
}

// titleWord capitalises each lowercase part of a word, keeping small words lowercase past the
// first and any part already holding a capital, such as 3D or iPhone.
func titleWord(word string, first bool) string {
	if !first && small[word] {
		return word
	}
	parts := strings.Split(word, "-")
	for i, part := range parts {
		if r, size := utf8.DecodeRuneInString(part); size > 0 && strings.ToLower(part) == part {
			parts[i] = string(unicode.ToUpper(r)) + part[size:]
		}
	}
	return strings.Join(parts, "-")
}

func truncateTitle(title string) string {
	if len(title) > MaxTitle {
		return strings.ToValidUTF8(title[:MaxTitle], "")
	}
	return title
}

// titleUntitled gives every item a migration marked untitled the title it would get today: its
// parent's, else its run's, else a placeholder.
func (s *Store) titleUntitled(ctx context.Context) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT m.id, m.kind, m.prompt, m.origin, m.origin_detail,
			coalesce(nullif(p.title, ''), nullif(r.title, ''), ''), p.id IS NULL
			FROM media m LEFT JOIN media p ON p.id = m.parent_id AND p.account_id = m.account_id AND p.title <> ''
			LEFT JOIN sets r ON r.id = m.set_id WHERE m.title = '' AND m.title_auto`)
		if err != nil {
			return err
		}
		type untitled struct {
			id    int64
			title string
			auto  bool
		}
		var found []untitled
		for rows.Next() {
			var u untitled
			var kind, prompt, origin, detail string
			if err := rows.Scan(&u.id, &kind, &prompt, &origin, &detail, &u.title, &u.auto); err != nil {
				rows.Close()
				return err
			}
			u.title = cmp.Or(u.title, placeholderTitle(kind, prompt, origin, detail))
			found = append(found, u)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for _, u := range found {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET title = ?, title_auto = ? WHERE id = ?", u.title, u.auto, u.id); err != nil {
				return err
			}
		}
		return nil
	})
}
