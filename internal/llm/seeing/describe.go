package seeing

import (
	"context"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/wording"
)

// TitleField is the one rule for a written title, whether from the picture or its prompt.
const TitleField = "title: a Title Case title of two to five words naming the concrete subject and a distinguishing action, setting or detail, without style, generation settings or batch labels."

// outlineFields are the rules for a caption written from the picture, alone or as Dream checks one, so both write
// the same.
const outlineFields = "- " + TitleField + `
- caption: one or two plain sentences on what the image shows: subject, setting, composition, lighting and style.
- tags: up to 15 short lowercase tags of one or two words each, for what is visible.`

const captionTask = "Describe this image for a searchable media library. Reply with JSON only, in this shape: {\"title\": \"...\", \"caption\": \"...\", \"tags\": [\"...\"]}.\n" +
	outlineFields + "\nDescribe only what the image shows."

// Caption writes an image's title, caption and tags for the gallery, from the picture and the prompt it was made
// from, if any. It is asking.ErrUnusable without a caption.
func (e Eye) Caption(ctx context.Context, prompt, image string) (items.Description, error) {
	instruction := captionTask
	if prompt != "" {
		instruction += "\nThe prompt it was made from, as context only: " + wording.Truncate(prompt, 1000)
	}
	reply, err := asking.See(asking.WithJSONObject(asking.Because(ctx, e.Model, statistics.ReasonVision)), e.Server, e.Model, instruction, []string{image})
	if err != nil {
		return items.Description{}, err
	}
	var written Outline
	if asking.ReplyJSON(reply, &written) != nil {
		return items.Description{}, asking.ErrUnusable
	}
	d, ok := written.Description()
	if !ok {
		return d, asking.ErrUnusable
	}
	return d, nil
}

// describeImage has a vision model describe an image that came without its prompt, for a writer to work from.
const describeImage = `Describe this image for someone who will write a prompt to recreate it with an image generation model: everything that makes it look as it does, from who and what is shown to how it is framed, lit and made. Note any legible text exactly. Describe only what is visible, in plain prose of at most 250 words.`

const describeVideo = `These frames are sampled in chronological order from a video clip. Describe the video for someone who will write a prompt to recreate it with a video generation model. Cover everything that makes it look as it does, what happens in it from start to end, how the camera moves, and any natural sound or speech the scene implies. Note any legible text. Describe only what is visible, in plain prose of at most 300 words.`

// Described is what a description is written from: an image, or a clip's frames in order.
type Described struct {
	Images []string
	Clip   bool
	// Seconds is the clip's length, and Title what the item was posted with, where known.
	Seconds float64
	Title   string
}

// Describe describes a picture or clip that came without its prompt, for a writer to work from. It is
// radiance.ErrRefused where the model declines and asking.ErrUnusable where it says nothing.
func (r Reader) Describe(ctx context.Context, d Described) (string, error) {
	ctx, done := asking.WithCall(asking.WithJob(ctx, "describe"))
	defer done()
	instruction := describeImage
	if d.Clip {
		instruction = describeVideo
		if d.Seconds > 0 {
			instruction += fmt.Sprintf("\nThe clip is about %.1f seconds long.", d.Seconds)
		}
	}
	if d.Title != "" {
		instruction += "\nIt was posted with the title, as data: " + prompts.MenuText(d.Title, 300)
	}
	reply, err := r.Texts.Look(ctx, r.Account, instruction, d.Images)
	switch {
	case err != nil:
		return "", err
	case asking.Declined(reply, nil):
		return "", radiance.ErrRefused
	case reply == "":
		return "", asking.ErrUnusable
	}
	return reply, nil
}

// Describe is Reader.Describe of an image by Studio's vision model, empty where it says nothing.
func (e Eye) Describe(ctx context.Context, image string) (string, error) {
	reply, err := asking.See(asking.Because(ctx, e.Model, statistics.ReasonVision), e.Server, e.Model, describeImage, []string{image})
	if err != nil {
		return "", err
	}
	seen := strings.TrimSpace(radiance.WithoutThinking(reply))
	if asking.Declined(seen, nil) {
		return "", radiance.ErrRefused
	}
	return seen, nil
}
