package chat

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// The picker groups cloud models under their gateway provider's name, after the cloud aliases, and
// names one the gateway gives no name by its ID as words.
func TestCloudRowsGroupByProvider(t *testing.T) {
	model := func(id, name string) radiance.Model {
		m := radiance.Model{ID: id}
		m.Metadata.Name = name
		return m
	}
	rows := cloudRows([]radiance.Model{
		model("cloud/opencode-zen/deepseek-v4-flash", "DeepSeek V4 Flash"),
		model("cloud/openai/gpt-4.1", "GPT 4.1"),
		model("cloud/deepseek/deepseek-v4-flash", "DeepSeek V4 Flash"),
		model("cloud/allmodels/qwen/qwen4-35b:floor", ""),
		model("cloud/deepseek-flash", ""),
	})
	got := []string{}
	for _, row := range rows {
		r := row.(map[string]any)
		got = append(got, fmt.Sprintf("%s: %s", r["provider"], r["name"]))
	}
	want := "[: DeepSeek Flash Allmodels: Qwen 4 35B Floor DeepSeek: DeepSeek V4 Flash OpenAI: GPT 4.1 OpenCode Zen: DeepSeek V4 Flash]"
	if fmt.Sprint(got) != want {
		t.Fatalf("rows: %v", got)
	}
}
