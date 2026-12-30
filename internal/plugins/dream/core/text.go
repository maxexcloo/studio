package core

import (
	"context"
	"database/sql"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/maxexcloo/studio/internal/h3"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/database"
)

// Excluded reports whether a prompt names a word or tag the account's Taste never includes, leaving
// out the labels of a model's format.
func Excluded(prompt string, never []string) bool {
	text := h3.Descriptive(prompt)
	return slices.ContainsFunc(never, func(e string) bool { return taste.Names(text, e) })
}

// Number reads a request number, which seconds carry as text.
func Number(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case string:
		n, err := strconv.ParseFloat(v, 64)
		return n, err == nil
	}
	return 0, false
}

// KindTitle names a kind in a status line.
func KindTitle(kind string) string {
	if kind == "video" {
		return "Video"
	}
	return "Image"
}

// Counted is a number of things by name, as "1 Image" or "20 Videos".
func Counted(n int, noun string) string {
	if n != 1 {
		noun += "s"
	}
	return strconv.Itoa(n) + " " + noun
}

func TrimPrompt(prompt string) string {
	for i := range prompt {
		if i >= 3500 {
			return prompt[:i]
		}
	}
	return prompt
}

func Sentence(text string) string {
	text = strings.TrimSpace(text)
	if text == "" || strings.HasSuffix(text, ".") {
		return text
	}
	return text + "."
}

// Apart counts only actual comparisons apart from the feed's other ready cards, against
// ComparisonUnseen, so multi-result love pairs and series sets never starve comparisons.
const Apart = `(c.source='comparison')`

// ParseAspect parses an aspect ratio such as "2:3", "16:9", "portrait", "landscape" or "square".
func ParseAspect(text string) (float64, bool) {
	switch strings.ToLower(strings.TrimSpace(text)) {
	case "portrait", "vertical":
		return 2. / 3, true
	case "landscape", "horizontal", "wide":
		return 3. / 2, true
	case "square":
		return 1, true
	}
	left, right, ok := strings.Cut(strings.TrimSpace(text), ":")
	if !ok {
		return 0, false
	}
	w, errW := strconv.ParseFloat(strings.TrimSpace(left), 64)
	h, errH := strconv.ParseFloat(strings.TrimSpace(right), 64)
	if errW != nil || errH != nil || w <= 0 || h <= 0 {
		return 0, false
	}
	r := w / h
	return r, r >= .25 && r <= 4
}

// Column reads one text column.
func Column(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]string, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var value string
		return value, rows.Scan(&value)
	})
}

// Distinct keeps up to limit non-empty values, each once, ignoring case and punctuation.
func Distinct(values []string, limit int) []string {
	seen := map[string]bool{}
	var out []string
	for _, value := range values {
		key := Normalised(value)
		if key != "" && !seen[key] && len(out) < limit {
			seen[key] = true
			out = append(out, strings.TrimSpace(value))
		}
	}
	return out
}

// Normalised is text's letters and digits in lower case, its words one space apart.
func Normalised(text string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) }), " ")
}
