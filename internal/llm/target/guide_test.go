package target

import (
	"strings"
	"testing"
)

// A guide reaches its writer whole and unchanged, whichever kinds of run it covers, with what this one makes.
func TestAGuideIsGivenWhole(t *testing.T) {
	t.Parallel()
	const guide = "Rules:\n- Be plain.\n- For edits, state the change.\n\nImage rules:\n- Name the lens.\n\nVideo rules:\n- Define <Subject 1> once.\n\nExample with references:\nsubject_definitions: an egg."
	for want, run := range map[string]GuideRun{
		"a new picture": {Kind: "image"}, "an edit of a picture it is given": {Kind: "edit"}, "a clip from words alone": {Kind: "video", Words: true}, "a clip": {Kind: "video"},
		"a clip that opens on a picture": {Kind: "video", Opens: true}, "a clip that ends on a picture": {Kind: "video", Ends: true},
		"a clip that opens on one picture and ends on another": {Kind: "video", Opens: true, Ends: true},
	} {
		got := GuideIn("M", []string{guide}, run)
		if !strings.Contains(got, guide) || !strings.Contains(got, "This prompt is for "+want+":") {
			t.Errorf("%s reads:\n%s", want, got)
		}
	}
	if got := GuideIn("M", []string{guide}, GuideRun{}); got != Guide("M", []string{guide}) || !strings.HasSuffix(got, guide) {
		t.Errorf("a run of no known kind reads:\n%s", got)
	}
	if GuideIn("M", nil, GuideRun{Kind: "image"}) != "" {
		t.Error("a model without a guide got one")
	}
}
