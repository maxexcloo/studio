package generation

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// The resolutions a call may name: a clip's short side, and an image's scale.
var (
	clipResolutions = []string{"480p", "720p", "1080p"}
	imageTiers      = []string{"1K", "2K", "4K"}
)

// Resolutions are every resolution a call may name.
func Resolutions() []string { return slices.Concat(clipResolutions, imageTiers) }

// requestSettings turns the tool's named controls, over its other settings, into one model's,
// leaving out and naming those its card says it doesn't take.
func (s Service) requestSettings(ctx context.Context, args Request, model string, card capability.Set) (provenance.Settings, []string, error) {
	settings := args.Settings
	if args.NegativePrompt != "" {
		settings.Negative = args.NegativePrompt
	}
	if len(args.References) > 0 {
		settings.References = nil
	}
	if len(args.Roles) > len(args.References) {
		return settings, nil, invalid("give roles one role for each reference")
	}
	if len(args.Transcripts) > 0 && (args.Kind != "audio" || len(args.Transcripts) > len(args.References)) {
		return settings, nil, invalid("give transcripts only for audio references, at most one for each")
	}
	for i, id := range args.References {
		ref := provenance.Reference{ID: id, Muted: slices.Contains(args.Muted, id)}
		if i < len(args.Roles) {
			ref.Role = args.Roles[i]
		}
		if i < len(args.Transcripts) {
			ref.Text = args.Transcripts[i]
		}
		settings.References = append(settings.References, ref)
	}
	// The queue refuses a song for a model whose card takes none.
	if args.Song != 0 {
		settings.References = append(settings.References, provenance.Reference{ID: args.Song, Role: "song"})
	}
	if len(args.LoRAs) > 0 {
		settings.LoRAs = nil
	}
	if len(settings.LoRAs) > 0 || len(args.LoRAs) > 0 {
		known, err := libraryloras.Load(ctx, s.Store)
		if err != nil {
			return settings, nil, err
		}
		if err := strengthsFit(known, settings.LoRAs); err != nil {
			return settings, nil, err
		}
		named, err := loras(known, args.LoRAs)
		if err != nil {
			return settings, nil, err
		}
		settings.LoRAs = append(settings.LoRAs, named...)
	}
	if args.Seconds < 0 {
		return settings, nil, invalid("choose a positive video length")
	}
	if args.Seconds > 0 {
		settings.Seconds = &args.Seconds
	}
	if args.Seed != nil {
		settings.Seed = nil
		if *args.Seed >= 0 {
			seed := provenance.Seed(*args.Seed)
			settings.Seed = &seed
		}
	}
	if args.Steps > 0 {
		steps := int64(args.Steps)
		settings.Steps = &steps
	}
	if args.Guidance != nil {
		settings.Guidance = args.Guidance
	}
	if args.Strength != nil {
		settings.Strength = args.Strength
	}
	if args.Sampler != "" {
		settings.Sampler = args.Sampler
	}
	if args.Scheduler != "" {
		settings.Scheduler = args.Scheduler
	}
	// The cloud takes the resolution and shape as asked. The size stays beside them for the local
	// model a job may move to, without an image's scale, which many of those don't make.
	cloud := s.Queue.ProviderOf(args.Kind, model) == provenance.ProviderCloud
	if cloud && args.Resolution != "" {
		settings.Resolution = strings.ToLower(args.Resolution)
		if imageTier(args.Resolution) > 0 {
			args.Resolution = ""
		}
	}
	switch {
	case args.Size != "":
		w, h := radiance.Size(args.Size)
		if w <= 0 || h <= 0 {
			return settings, nil, invalid("give size as WIDTHxHEIGHT")
		}
		if err := card.CheckLeast(w, h); err != nil {
			return settings, nil, invalid(strings.TrimPrefix(err.Error(), failures.ErrInvalidJob.Error()+": "))
		}
		settings.Size, settings.Aspect = args.Size, ""
	case args.Aspect != "" || args.Resolution != "":
		size, err := sizeFor(args, card)
		if err != nil {
			return settings, nil, err
		}
		settings.Size = size
		if cloud && args.Aspect != "" {
			settings.Aspect = shapeOf(args.Aspect)
		}
	}
	// A card Studio hasn't read says nothing, so its model keeps every control.
	var dropped []string
	if card.Kind != "" {
		if settings.Negative != "" && !card.Negative {
			settings.Negative = ""
			dropped = append(dropped, "negative_prompt: "+model+" takes none")
		}
		if settings.Steps != nil && card.FixedSteps > 0 && int(*settings.Steps) != card.FixedSteps {
			settings.Steps = nil
			dropped = append(dropped, fmt.Sprintf("steps: %s always runs %d", model, card.FixedSteps))
		}
		if settings.Sampler != "" && len(card.Samplers) > 0 && !slices.Contains(card.Samplers, settings.Sampler) {
			settings.Sampler = ""
			dropped = append(dropped, "sampler: "+model+" takes "+strings.Join(card.Samplers, ", "))
		}
		// Only a video model's card lists its schedulers.
		if settings.Scheduler != "" && card.Kind == "video" && !slices.Contains(card.Schedulers, settings.Scheduler) {
			settings.Scheduler = ""
			dropped = append(dropped, "scheduler: "+model+" takes "+cmp.Or(strings.Join(card.Schedulers, ", "), "none"))
		}
	}
	return settings, dropped, nil
}

// withPictures adds characters' pictures after a request's own references, as many as the model's
// card leaves room for; a video takes them only as reference pictures, never as a frame.
func withPictures(kind string, references []provenance.Reference, pictures []int64, card capability.Set) []provenance.Reference {
	most, role := 0, ""
	switch {
	case kind == "image" && card.Kind == "":
		most = capability.MaxReferences
	case kind == "image":
		most = card.References
	case kind == "video":
		most, role = card.VideoReferences, "reference"
	}
	used := 0
	for _, r := range references {
		switch {
		case kind == "image" || r.Role == "reference":
			used++
		case (r.Role == "" || r.Role == "start" || r.Role == "end") && !card.KeyframesWithRefs:
			return references
		}
	}
	out := slices.Clone(references)
	for _, id := range pictures {
		if used < most && !slices.ContainsFunc(references, func(r provenance.Reference) bool { return r.ID == id }) {
			out = append(out, provenance.Reference{ID: id, Role: role})
			used++
		}
	}
	return out
}

// besidePictures is a still's history once its characters' pictures are among its references, with a step
// saying so where the model had no room for them all. A clip starts from a picture of them instead.
func besidePictures(history provenance.PromptHistory, kind string, references []provenance.Reference, pictures []int64) provenance.PromptHistory {
	left := 0
	for _, id := range pictures {
		if !slices.ContainsFunc(references, func(r provenance.Reference) bool { return r.ID == id }) {
			left++
		}
	}
	if kind != "image" || left == 0 {
		return history
	}
	prompt, negative := history.Words()
	return history.With(provenance.PromptStep{Step: provenance.StepSkipped, Prompt: prompt, Negative: negative,
		Detail: fmt.Sprintf("%d of %d character pictures left out, as the model takes no more", left, len(pictures))})
}

// aspectWords are the shapes assistants name in words.
var aspectWords = map[string]string{"portrait": "2:3", "vertical": "2:3", "tall": "2:3",
	"landscape": "3:2", "horizontal": "3:2", "wide": "3:2", "square": "1:1"}

// shapeOf is an aspect as an assistant wrote it (16:9, 16/9 or a word) as width:height.
func shapeOf(aspect string) string {
	aspect = strings.ToLower(strings.TrimSpace(aspect))
	return strings.ReplaceAll(cmp.Or(aspectWords[aspect], aspect), "/", ":")
}

// sizeFor is the requested aspect, else the shape of the model's default size, at a video's named
// resolution, else the model's canvas (Area), within its card.
func sizeFor(args Request, card capability.Set) (string, error) {
	width, height := radiance.Size(card.DefaultSize)
	shaped := width > 0 && height > 0
	ratio := 1.0
	switch {
	case args.Aspect != "":
		var ok bool
		if ratio, ok = capability.Ratio(shapeOf(args.Aspect)); !ok {
			return "", invalid("give the aspect as width:height, such as 16:9")
		}
	case args.Kind == "video":
		ratio = 16.0 / 9
	case shaped:
		ratio = float64(width) / float64(height)
	}
	area := card.Area()
	side := imageTier(args.Resolution)
	switch {
	case side > 0 && args.Kind == "image":
		// A card that names no limit makes its default size, else about a megapixel.
		native := max(card.MaxPixels, area)
		makes := func(side int) bool { return side*side <= native && side*side >= min(card.MinPixels, native) }
		if !makes(side) {
			offered := slices.DeleteFunc(slices.Clone(imageTiers), func(tier string) bool { return !makes(imageTier(tier)) })
			instead := "leave resolution out"
			if len(offered) > 0 {
				instead = "choose " + strings.Join(offered, " or ") + ", or " + instead
			}
			return "", invalid("this model doesn't make " + strings.ToUpper(args.Resolution) + " natively; " + instead)
		}
		area = side * side
	case slices.Contains(clipResolutions, args.Resolution):
		short, _ := strconv.Atoi(strings.TrimSuffix(args.Resolution, "p"))
		area = int(float64(short*short) * max(ratio, 1/ratio))
	case args.Resolution != "":
		return "", invalid("choose a video resolution of 480p, 720p or 1080p, or an image's of 1K, 2K or 4K")
	}
	return card.Fit(ratio, area), nil
}

// imageTier is the side of the square canvas an image resolution names: 1024 for 1K, 2048 for 2K
// and 4096 for 4K, else 0.
func imageTier(resolution string) int {
	switch strings.ToUpper(resolution) {
	case "1K", "2K", "4K":
		return 1024 * int(resolution[0]-'0')
	}
	return 0
}

// draftSize is the size a draft runs at on a model: about 1K where it is Fast and the call sizes nothing
// itself. An edit in no named shape keeps its picture's.
func draftSize(args Request, made provenance.Settings, card capability.Set) string {
	if card.Speed != settings.SpeedFast || args.Size != "" || args.Resolution != "" || args.Settings.Size != "" || args.Settings.Resolution != "" {
		return made.Size
	}
	if args.Aspect != "" {
		// requestSettings has refused one that doesn't read.
		ratio, _ := capability.Ratio(shapeOf(args.Aspect))
		return card.Draft(ratio)
	}
	if len(made.References) > 0 || made.Aspect != "" {
		return made.Size
	}
	return card.Draft(0)
}

// overRecipe is a recipe's settings with the ones a call names over them; a shape it names replaces
// the recipe's.
func overRecipe(recipe, named provenance.Settings, shaped bool) (provenance.Settings, error) {
	if shaped || named.Size != "" || named.Aspect != "" || named.Resolution != "" {
		recipe.Size, recipe.Aspect, recipe.Resolution = "", "", ""
	}
	recipe.LoRAs = slices.Clone(recipe.LoRAs)
	changes, err := json.Marshal(named)
	if err != nil {
		return recipe, err
	}
	return recipe, json.Unmarshal(changes, &recipe)
}
