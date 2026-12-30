package tools

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// What generation refuses reads as a tool's refusal, with the rule a log names.
func TestRefusalsReadAsATools(t *testing.T) {
	for _, c := range []struct {
		err  error
		rule string
		says string
	}{
		{generation.Invalid{Reason: "give a size"}, "arguments", plugin.ErrToolArguments.Error() + ": give a size"},
		{generation.Invalid{Rule: "taste", Reason: "no fog"}, "taste", plugin.ErrToolArguments.Error() + ": no fog"},
	} {
		if err := asRefusal(c.err); !errors.Is(err, plugin.ErrToolArguments) || plugin.Rule(err) != c.rule || err.Error() != c.says {
			t.Errorf("%+v reads %q, ruled by %q", c.err, err, plugin.Rule(err))
		}
	}
	if err := asRefusal(generation.Unavailable{Message: "none fits"}); err != (plugin.ToolError{Message: "none fits"}) {
		t.Errorf("a want of a model reads %#v", err)
	}
	if other := errors.New("offline"); asRefusal(other) != other || asRefusal(nil) != nil {
		t.Error("a failure was changed")
	}
}

func TestToolsHideInactiveFeatures(t *testing.T) {
	bare := Studio(plugin.Services{SingleUser: true, Enabled: func(string) bool { return false }})
	for _, absent := range []string{"accounts", "delete_account", "delete_benchmark"} {
		if _, ok := bare[absent]; ok {
			t.Errorf("single-user without benchmarks offered %s", absent)
		}
	}
	for name, needle := range map[string]string{
		"control_queue": "run_locally",
		"maintenance":   "run_benchmark",
	} {
		if strings.Contains(string(bare[name].InputSchema), needle) {
			t.Errorf("%s schema leaked %q while its feature was off", name, needle)
		}
	}
	// The assistant is part of every Studio, so its arguments are always offered.
	for name, needle := range map[string]string{"set_preferences": "enhance", "set_settings": "imageCount", "generate": "enhance_add_ons", "reuse": "enhance"} {
		if !strings.Contains(string(bare[name].InputSchema), needle) {
			t.Errorf("%s schema left out %q", name, needle)
		}
	}
	if strings.Contains(string(bare["control_queue"].InputSchema), "pause_dream") {
		t.Error("control_queue offered pause_dream while Dream was off")
	}
	full := Studio(plugin.Services{
		Enabled: func(string) bool { return true },
		Admin: &plugin.Admin{
			Benchmarks:  func(context.Context, accounts.Account, plugin.BenchmarkQuery) (any, error) { return nil, nil },
			CheckUpdate: func(context.Context, accounts.Account, plugin.None) (any, error) { return nil, nil },
		},
	})
	if !strings.Contains(full["maintenance"].Description, "update") {
		t.Errorf("maintenance description omitted updates when updater is available: %q", full["maintenance"].Description)
	}
	if !full["delete_benchmark"].MCPOnly || !full["delete_benchmark"].Destructive {
		t.Errorf("delete_benchmark should be destructive and MCP-only: %+v", full["delete_benchmark"])
	}
	if strings.Contains(bare["models"].Description, "cloud") || strings.Contains(string(bare["maintenance"].InputSchema), "cloud") {
		t.Error("schemas mentioned cloud while the cloud plugin was off")
	}
	multi := Studio(plugin.Services{Enabled: func(string) bool { return false }})
	for _, forbidden := range []string{"cloudModels", "dream"} {
		if strings.Contains(string(multi["accounts"].InputSchema), forbidden) {
			t.Errorf("accounts features enum leaked %q while its plugin was off", forbidden)
		}
	}
}
