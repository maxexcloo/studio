package radiance

import "testing"

func TestTemporaryTextReadsTheStatusInAKeptError(t *testing.T) {
	for text, want := range map[string]bool{
		"Radiance returned HTTP 500: worker lost": true,
		"Radiance returned HTTP 429":              true,
		"connection reset by peer":                true,
		"Radiance returned HTTP 400: bad prompt":  false,
		"Radiance lost this video again after Studio sent it once more: Radiance returned HTTP 404": false,
	} {
		if got := TemporaryText(text); got != want {
			t.Errorf("TemporaryText(%q) = %v, want %v", text, got, want)
		}
	}
}
