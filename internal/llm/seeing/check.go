package seeing

import (
	"cmp"
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

const checkReply = `"whole": true or false, "fault": "<what is wrong with a body, or none>", "artifacts": 1-10, "anatomy": 1-10, "placement": 1-10, "placement_fault": "<what is wrong with how someone is placed, or none>", "lettering": 1-10, "sharpness": 1-10, "composition": 1-10, "adherence": 1-10`

// checkTask asks for an image's marks against the prompt that made it, and—in the same vision
// call when requested—also scores project-brief adherence and writes the gallery title, caption
// and tags so each Dream image needs one vision pass instead of up to three.
func checkTask(prompt string, brief []string, caption bool) string {
	lines := []string{
		"Check this AI-generated image for faults. Mark each of these from 1 (ruined) to 10 (faultless), judging only what is visible:",
		"- whole: false only where a body is plainly malformed, or someone the prompt has once is there twice. What the prompt or style means, and what is hidden, cropped, touching or reflected, is no fault. In doubt, true.",
		"- artifacts: noise, smears, banding, grid or dot patterns, melted detail, waxy or plastic-looking surfaces.",
		"- anatomy: faces, hands, limbs and proportions are right; 10 when it shows no people or animals.",
		"- placement: each person sits, lies, leans and stands on, in and beside things as a real body could, with their weight on something that can carry it, nothing passing through furniture, walls or another body, and a posture one could hold; 10 when it shows no people or animals.",
		"- lettering: any text in the image is legible and spelled right; 10 when it has none.",
		"- sharpness: the subject is in focus, without unwanted blur or haze.",
		"- composition: the framing and cropping suit the subject.",
		"- adherence: it shows what the prompt describes, with nothing important missing or changed.",
	}
	shape := checkReply
	if brief != nil {
		lines = append(lines, "- brief_score: how well this image meets the project brief below from 1 (misses it) to 10 (meets it).",
			"- brief_note: one short line on what misses or works against the brief.")
		shape += `, "brief_score": 1-10, "brief_note": "<one short line on what misses or works>"`
	}
	if caption {
		lines = append(lines, outlineFields)
		shape += `, "title": "...", "caption": "...", "tags": ["..."]`
	}
	lines = append(lines, prompts.JSON("{"+shape+"}"), prompts.Data("the prompt and brief below"))
	out := prompts.Lines(lines...) + "\nPrompt: " + prompt
	if brief != nil {
		out += "\n" + strings.Join(brief, "\n")
	}
	return out
}

// Marks are an image's marks as a model gave them, from 1 (ruined) to 10 (faultless); one it left out is 0.
type Marks struct {
	Artefacts, Anatomy, Placement, Lettering, Sharpness, Composition, Adherence float64
}

// Checked is what a check found, as the model wrote it but for its marks' spelling.
type Checked struct {
	Marks
	// Whole is false where a body is malformed, as Fault says, and nil where the model didn't say.
	Whole          *bool
	Fault          string
	PlacementFault string `json:"placement_fault"`
	// BriefScore and BriefNote say how well it meets the brief, where one was given.
	BriefScore int    `json:"brief_score"`
	BriefNote  string `json:"brief_note"`
	// Outline is its caption, where one was asked for.
	Outline
}

// Check marks a generated image for faults and for how fully it shows its prompt, scores it against a project's
// brief, in lines and nil for none, and captions it where caption says so.
func (e Eye) Check(ctx context.Context, prompt string, brief []string, caption bool, image string) (Checked, error) {
	text, err := asking.See(asking.WithJSONObject(asking.Because(ctx, e.Model, statistics.ReasonVision)), e.Server, e.Model, checkTask(prompt, brief, caption), []string{image})
	if err != nil {
		return Checked{}, err
	}
	var reply struct {
		Checked
		Artifacts float64
	}
	if err := asking.ReplyJSON(text, &reply); err != nil {
		return Checked{}, err
	}
	reply.Artefacts = cmp.Or(reply.Artefacts, reply.Artifacts)
	return reply.Checked, nil
}
