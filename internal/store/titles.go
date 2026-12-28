package store

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"regexp"
	"slices"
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

const (
	// medium is a kind of picture after any words for its style, such as "candid 35mm flash photograph".
	medium = `(?:(?:a|an|the|aerial|amateur|analogue?|anime|black[ -]and[ -]white|candid|cinematic|close-up|colou?r|digital|documentary|editorial|film|flash|handheld|high-quality|hyper-?realistic|live-action|macro|oil|photorealistic|professional|raw|realistic|slow-motion|studio|vertical|vintage|watercolou?r|wide|\d+mm)\s+)*` +
		`(?:clip|drawing|footage|illustration|image|painting|photo|photograph|photography|picture|render|rendering|shot|snapshot|still|video)`
	// look names a quality of the picture itself, and looks introduces one: "with fine film grain".
	look  = `(?:bokeh|colou?r grading|colou?rs?|contrast|depth of field|details?|grain|lighting|texture|tones?)`
	looks = `\s+(?:in|on|shot|taken|with)\s.*?\b` + look + `\b`
)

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
	// framing is how a prose prompt starts before naming its subject, such as "candid 35mm photograph
	// with fine grain of a".
	framing = regexp.MustCompile(`(?i)^` + medium + `(?:` + looks + `.*?)?\s+(?:of|showing|depicting|featuring)\s+(?:(?:a|an|the)\s+)?|^(?:a|an|the)\s+`)
	// styleOnly is a part that says how the picture looks and nothing of what it shows.
	styleOnly = regexp.MustCompile(`(?i)^` + medium + `(?:` + looks + `.*)?$|^(?:[\w'-]+\s+){0,3}` + look + `$`)
	sentence  = regexp.MustCompile(`[.;!?]\s+|\n+`)
)

// small words stay lowercase inside a title.
var small = map[string]bool{"a": true, "an": true, "and": true, "as": true, "at": true, "by": true, "for": true, "from": true,
	"in": true, "into": true, "of": true, "on": true, "or": true, "the": true, "to": true, "with": true}

// starts opens a phrase, besides the small words that do and a verb such as "crossing", so a title
// may end before it.
var starts = regexp.MustCompile(`(?i)^(?:above|across|after|against|along|among|and|are|around|as|at|before|behind|below|beneath|beside|between|beyond|by|down|during|for|from|has|have|holds|in|inside|into|is|near|of|on|or|out|outside|over|past|sits|stands|that|through|to|toward|towards|under|up|walks|wears|which|while|who|with|within|without|[a-z]{2,}ing)$`)

// nouns ends in -ing without being a verb.
var nouns = regexp.MustCompile(`(?i)^(?:building|ceiling|clearing|clothing|earring|evening|lightning|morning|painting|railing|spring|string|swing|wedding)$`)

// wholePhrase cuts words to about six where a phrase ends, running a little over rather than leaving
// only two or three.
func wholePhrase(words []string) []string {
	opens := func(word string) bool { return starts.MatchString(word) && !nouns.MatchString(word) }
	// One just after another is part of its phrase, as in "wearing long flowing silk".
	ends := func(i int) bool {
		return i == len(words) || opens(words[i]) && (small[strings.ToLower(words[i])] || !slices.ContainsFunc(words[max(i-2, 0):i], opens))
	}
	for _, i := range []int{6, 5, 4, 7, 8, 3, 2} {
		if i <= len(words) && ends(i) {
			return words[:i]
		}
	}
	return words[:min(len(words), 6)]
}

// promptTitle is a Title Case title of about six words from the first sentence of prompt that says
// what it shows, leaving out references to inputs, field names, markup, quality tags and its style.
func promptTitle(prompt string) string {
	for _, part := range sentence.Split(prompt, -1) {
		if reference.MatchString(part) {
			continue
		}
		part = markup.ReplaceAllString(fieldName.ReplaceAllString(strings.TrimSpace(part), ""), " ")
		var words []string
		for segment := range strings.SplitSeq(part, ",") {
			segment = strings.Join(strings.Fields(segment), " ")
			if segment == "" || quality.MatchString(segment) {
				continue
			}
			segment = framing.ReplaceAllString(segment, "")
			if styleOnly.MatchString(segment) {
				continue
			}
			words = strings.Fields(segment)
			if len(words) > 1 {
				break
			}
		}
		if len(words) == 0 {
			continue
		}
		words = wholePhrase(words)
		for len(words) > 1 && small[strings.ToLower(words[len(words)-1])] {
			words = words[:len(words)-1]
		}
		return truncateTitle(titleCase(strings.Join(words, " ")))
	}
	return ""
}

// titleCase is a written title in Title Case.
func titleCase(title string) string {
	words := strings.Fields(title)
	for i, word := range words {
		words[i] = titleWord(word, i == 0)
	}
	return strings.Join(words, " ")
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

// titleCased puts written titles saved in sentence case into Title Case, with those items took from
// a parent's written one. A title a person typed stays as it is.
func (s *Store) titleCased(ctx context.Context) error {
	return s.Write(ctx, func(tx *sql.Tx) error {
		// An item's parent is older, so it comes first.
		rows, err := tx.QueryContext(ctx, `SELECT m.id, m.title, m.title_auto, CASE WHEN p.title = m.title THEN p.id ELSE 0 END
			FROM media m LEFT JOIN media p ON p.id = m.parent_id AND p.account_id = m.account_id WHERE m.title <> '' ORDER BY m.id`)
		if err != nil {
			return err
		}
		written := map[int64]bool{}
		changed := map[int64]string{}
		for rows.Next() {
			var id, parent int64
			var title string
			var auto bool
			if err := rows.Scan(&id, &title, &auto, &parent); err != nil {
				rows.Close()
				return err
			}
			if !auto && !written[parent] {
				continue
			}
			written[id] = true
			if cased := titleCase(title); cased != title {
				changed[id] = cased
			}
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for id, title := range changed {
			if _, err := tx.ExecContext(ctx, "UPDATE media SET title = ? WHERE id = ?", title, id); err != nil {
				return err
			}
		}
		return nil
	})
}
