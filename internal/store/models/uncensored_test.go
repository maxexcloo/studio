package models

import (
	"crypto/sha256"
	"testing"
)

func TestNamedUncensored(t *testing.T) {
	t.Parallel()
	sum := sha256.Sum256([]byte("family"))
	for name, want := range map[string]bool{
		"cloud/writer-uncensored":  true,
		"local-35b-a3b-uncensored": true,
		"text-31b-heretic":         true,
		"Text-31B-Abliterated-v2":  true,
		"video-v3-family-max-i8":   true,
		"video-v3-FamilyMax-i8":    true,
		"cloud/writer":             false,
		"text-31b":                 false,
		"video-v3-i8":              false,
		"video-otherfamily-i8":     false,
		"video-fam-ily-i8":         false,
		"":                         false,
	} {
		if got := namedUncensored(name, [8]byte(sum[:8])); got != want {
			t.Errorf("%q reads as uncensored: %v, want %v", name, got, want)
		}
	}
}
