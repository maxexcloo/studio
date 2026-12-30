package jobs_test

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// A change and a character's words join the prompt where its format takes them, and the history ends
// on what was sent.
func TestAJobsWordsAndHistoryAgree(t *testing.T) {
	t.Parallel()
	const clip = "integrated_multimodal_description: [Shot 1] She walks.\n\noverall_soundscape: Waves."
	for name, c := range map[string]struct {
		in         jobs.JobInput
		want, last string
	}{
		"plain": {jobs.JobInput{Prompt: "a boat", History: provenance.PromptHistory{{Step: provenance.StepTyped, Prompt: "a boat"}}}, "a boat", "a boat"},
		"changed": {jobs.JobInput{Prompt: "a boat", Change: "at dusk", History: provenance.PromptHistory{{Step: provenance.StepTyped, Prompt: "a boat"}, {Step: provenance.StepFixed, Prompt: "a boat"}}},
			"a boat, at dusk", "a boat, at dusk"},
		"led": {jobs.JobInput{Prompt: "Mara, a tall woman\n\n" + clip, History: provenance.PromptHistory{{Step: provenance.StepCharacters, Prompt: "Mara, a tall woman\n\n" + clip}}},
			"integrated_multimodal_description: [Shot 1] Mara, a tall woman. She walks.\n\noverall_soundscape: Waves.",
			"integrated_multimodal_description: [Shot 1] Mara, a tall woman. She walks.\n\noverall_soundscape: Waves."},
	} {
		job := c.in.Job("video", "")
		var request struct{ Prompt string }
		if err := json.Unmarshal(job.Request, &request); err != nil {
			t.Fatal(err)
		}
		if last := job.History[len(job.History)-1].Prompt; request.Prompt != c.want || last != c.last {
			t.Errorf("%s sent %q and its history ends on %q", name, request.Prompt, last)
		}
	}
}
