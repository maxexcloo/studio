package config

import (
	"os"
	"slices"
	"strings"
)

// The settings Administration › Models' roles replaced. A studio.yaml or environment that still
// holds one is read as its role's, below anything set for the role itself, so an older one keeps
// working; setting the role in the app takes the old key out of the file.
const (
	oldText       = "assistant.model"
	oldBackground = "assistant.away-model"
	oldWriter     = "plugins.dream.writer-model"
	// DreamModels was the models Dream makes with, now each model's Use in Dream in Library.
	DreamModels = "plugins.dream.models"
	// MicroBenchmark was the command of a benchmark Studio no longer runs, which nothing replaces.
	MicroBenchmark = "benchmarks.microbenchmark"
)

var retired = []string{oldText, oldBackground, oldWriter, DreamModels, MicroBenchmark}

// replaced is the old keys a role's setting took over.
func replaced(key string) []string {
	switch key {
	case "models.text":
		return []string{oldText}
	case "models.background-text":
		return []string{oldBackground, oldWriter}
	}
	return nil
}

// old is the value an old key still has, from its environment variable or the file.
func old(tree map[string]any, key string) string {
	if v := strings.TrimSpace(os.Getenv(EnvVar(key))); v != "" {
		return v
	}
	v, _ := lookup(tree, key)
	text, _ := v.(string)
	return text
}

// oldModel is what a role's old keys come to. text is the Text model: Dream's writer only wrote where
// that was in the cloud or unset.
func oldModel(tree map[string]any, key, text string) string {
	switch key {
	case "models.text":
		return old(tree, oldText)
	case "models.background-text":
		if v := old(tree, oldBackground); v != "" {
			return v
		}
		if text == "" || strings.HasPrefix(text, "cloud/") {
			return old(tree, oldWriter)
		}
	}
	return ""
}

// dropRetired takes the old keys out of tree, which nothing decodes them from.
func dropRetired(tree map[string]any) {
	for _, key := range retired {
		removeKey(tree, key)
	}
	if block, ok := tree["assistant"]; ok && block == nil {
		delete(tree, "assistant")
	}
}

// Retired is the old keys this file or the environment still sets.
func (f File) Retired() []string {
	tree := f.snapshot()
	return slices.DeleteFunc(slices.Clone(retired), func(key string) bool {
		_, ok := lookup(tree, key)
		return !ok && !HasEnv(key)
	})
}

// OldDreamModels is the list of Dream's models an older file or environment holds; ok is false where
// neither does.
func (f File) OldDreamModels() (models []string, ok bool) {
	if v, set, err := parseEnv(Setting{Key: DreamModels, Kind: "list"}); err == nil && set {
		return asStringSlice(v)
	}
	v, set := lookup(f.snapshot(), DreamModels)
	if !set {
		return nil, false
	}
	return asStringSlice(v)
}
