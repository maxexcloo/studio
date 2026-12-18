package chat

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// The picker groups cloud models by their maker, else the gateway provider serving them, after the
// cloud aliases, and names the provider on a model more than one serves, even under different makers.
func TestCloudRowsGroupByMaker(t *testing.T) {
	model := func(id, name, owner string) radiance.Model {
		m := radiance.Model{ID: id, Owner: owner}
		m.Metadata.Name = name
		return m
	}
	rows := cloudRows([]radiance.Model{
		model("cloud/opencode-zen/deepseek-v4-flash", "DeepSeek V4 Flash", "deepseek"),
		model("cloud/openai/gpt-4.1", "GPT 4.1", "openai"),
		model("cloud/deepseek/deepseek-v4-flash", "DeepSeek V4 Flash", "deepseek"),
		model("cloud/openai/gpt-5.4-mini", "GPT 5.4 Mini", "system"),
		model("cloud/opencode-zen/gpt-5.4-mini", "GPT 5.4 Mini", "opencode"),
		model("cloud/refuseless/glm-5.3", "", ""),
		model("cloud/deepseek-flash", "", ""),
	})
	got := []string{}
	for _, row := range rows {
		r := row.(map[string]any)
		got = append(got, fmt.Sprintf("%s: %s", r["provider"], r["name"]))
	}
	want := "[: DeepSeek Flash deepseek: DeepSeek V4 Flash · opencode-zen deepseek: DeepSeek V4 Flash · deepseek openai: GPT 4.1 opencode: GPT 5.4 Mini · opencode-zen refuseless: glm-5.3 system: GPT 5.4 Mini · openai]"
	if fmt.Sprint(got) != want {
		t.Fatalf("rows: %v", got)
	}
}
