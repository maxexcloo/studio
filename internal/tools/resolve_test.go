package tools

import (
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/plugin"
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
		if err := AsRefusal(c.err); !errors.Is(err, plugin.ErrToolArguments) || plugin.Rule(err) != c.rule || err.Error() != c.says {
			t.Errorf("%+v reads %q, ruled by %q", c.err, err, plugin.Rule(err))
		}
	}
	if err := AsRefusal(generation.Unavailable{Message: "none fits"}); err != (plugin.ToolError{Message: "none fits"}) {
		t.Errorf("a want of a model reads %#v", err)
	}
	if other := errors.New("offline"); AsRefusal(other) != other || AsRefusal(nil) != nil {
		t.Error("a failure was changed")
	}
}
