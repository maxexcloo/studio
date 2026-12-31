package assistant

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/tools"
	"github.com/maxexcloo/studio/internal/wording"
)

// motionIdeasCount is how many motion ideas a menu shows, chosen from motionIdeasAsked.
const (
	motionIdeasCount = 6
	motionIdeasAsked = 3 * motionIdeasCount
)

// motionAsk is what one menu's motion ideas are asked for with, and checked against.
type motionAsk struct {
	// silent is a model that makes no sound.
	silent bool
	// extends is a clip carried on from its last frame, rather than an image brought to life.
	extends bool
	// seconds is the clip's length, and cuts says its model and length hold more than one shot.
	seconds float64
	cuts    bool
	// shown are ideas the account's menus lately held, and clips what its latest videos show, which
	// keep checks the ideas against.
	shown []NextStep
	clips []string
}

// motionAsk paces a menu's ideas to the clip the account's Animate menu makes, and keeps them apart
// from the menu's last ones.
func (s *Service) motionAsk(ctx context.Context, a accounts.Account, key savedKey, item items.Media) *motionAsk {
	s.recall(ctx, key)
	ask := &motionAsk{seconds: animatedSeconds, shown: s.saved.ideas(key), clips: s.recentMotions(ctx, a.ID), extends: item.Kind == "video"}
	if shown := motion.ActionPreview(item.Prompt); ask.extends && shown != "" {
		ask.clips = append(ask.clips, shown)
	}
	if s.Queue == nil || s.Radiance == nil {
		return ask
	}
	video, err := tools.ResolveModel(ctx, s.Services, a, generation.RoleAnimate, "")
	if err != nil {
		return ask
	}
	model := video.Model
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return ask
	}
	if video, err := s.Generation(ctx, models, model); err == nil {
		ask.silent = !video.Audio
		if usual, err := s.clipSeconds(ctx, a, video, model); err == nil && usual > 0 {
			ask.seconds = usual
		}
	}
	prompting, err := s.Store.Models.Prompting(ctx, radiance.Kin(models, model))
	if err != nil {
		slog.Warn("Studio could not read a model's prompt format", "model", model, "error", err)
	}
	ask.cuts = motion.Cuts(prompting, ask.seconds)
	return ask
}

// count words how many beats each idea holds.
func (m *motionAsk) count() string {
	least, most := motion.Beats(m.seconds)
	if least > 1 {
		return fmt.Sprintf("%d to %d", least, most)
	}
	return fmt.Sprintf("up to %d", most)
}

// instruction asks for a menu's motion ideas: small scenes grounded in the image.
func (m *motionAsk) instruction() string {
	take := "The clip is one continuous take in real time."
	if m.cuts {
		take = "It may cut once to a new angle on the same action, in real time."
	}
	sound, speech := " with natural sound", motion.Speaking+" Put the words in quotation marks."
	if m.silent {
		sound, speech = "", "The clip has no sound, so nobody speaks."
	}
	opens := "opens on this image as its first frame"
	if m.extends {
		opens = "carries on from this one's last frame, without repeating what it already showed"
	}
	return strings.Join([]string{
		fmt.Sprintf(`Under "motion", name %d ideas for a %s second video clip%s that %s; Studio shows the person the %d that differ most. Each is a small scene in which something happens, played at the picture's own register, from quiet to wild:`,
			motionIdeasAsked, strconv.FormatFloat(m.seconds, 'f', -1, 64), sound, opens, motionIdeasCount),
		`- "beats": ` + m.count() + ` in time order, each one present-tense sentence of 8 to 16 words showing one clear event, which takes 2 to 3 seconds to see. Each happens because of the one before, and one that fills the clip is as good as several. A glance can be one where it means something here; a camera move alone never is.`,
		"- Everyone's look and outfit, the place, style and light stay. Whoever comes in is an adult or an animal who belongs there. " + speech,
		`- "camera": one sentence starting "The camera" that says how it follows this action. ` + take,
		"- Make the ideas differ in what happens and how it is told, not only in detail.",
	}, "\n")
}

// quotes reports whether text quotes a spoken line.
func quotes(text string) bool {
	return strings.Count(text, `"`) >= 2 || strings.Contains(text, "“") || h3.Speaks(text)
}

// Overlap is the share of two texts' distinct content words they have in common (Jaccard), leaving
// out the words to ignore.
func Overlap(a, b string, ignore map[string]bool) float64 {
	set := func(text string) map[string]bool {
		out := map[string]bool{}
		for _, word := range wording.Words(text) {
			if !wording.MinorWords[word] && !ignore[word] {
				out[word] = true
			}
		}
		return out
	}
	x, y := set(a), set(b)
	shared := 0
	for word := range x {
		if y[word] {
			shared++
		}
	}
	if union := len(x) + len(y) - shared; union > 0 {
		return float64(shared) / float64(union)
	}
	return 1
}

// sameIdea is the word overlap past which two motion ideas are paraphrases of one.
const sameIdea = 0.5

// motionIdea is a next-steps motion idea as the writer returns it: what happens beat by beat, and the
// camera that follows it.
type motionIdea struct {
	Label  string   `json:"label"`
	Brief  string   `json:"brief"`
	Beats  []string `json:"beats"`
	Camera string   `json:"camera"`
}

// step is the idea as the menu offers it, its beats in order and then its camera as the request.
func (i motionIdea) step() NextStep {
	var request []string
	for _, line := range append(slices.Clone(i.Beats), i.Camera) {
		if line = strings.TrimSpace(line); line == "" {
			continue
		}
		if !strings.ContainsAny(line[len(line)-1:], `.!?"`) && !strings.HasSuffix(line, "”") {
			line += "."
		}
		request = append(request, line)
	}
	return NextStep{Label: prompts.MenuText(i.Label, 40), Brief: prompts.MenuBrief(i.Brief, maxBrief), Request: prompts.MenuText(strings.Join(request, " "), 1200)}
}

// cameraBeat opens a beat that only moves the camera.
var cameraBeat = regexp.MustCompile(`(?i)^\s*(?:the |a )?(?:camera|view|shot|frame|lens)\b`)

// fits reports whether an idea works as a clip: something happens that isn't the camera's move, a camera
// goes with it, and nobody speaks in a silent one. How quiet it is, how many beats it takes and whom
// anyone looks at are the idea's own.
func (i motionIdea) fits(silent bool) bool {
	happens := slices.ContainsFunc(i.Beats, func(beat string) bool { return strings.TrimSpace(beat) != "" && !cameraBeat.MatchString(beat) })
	return happens && strings.TrimSpace(i.Camera) != "" && !(silent && quotes(i.step().Request))
}

// keep is the usable ideas: scenes that fit the clip and repeat neither one another
// nor what the account has lately seen or made.
func (m *motionAsk) keep(ideas []motionIdea) (kept []NextStep) {
	_, most := motion.Beats(m.seconds)
	had := slices.Clone(m.shown)
	for _, clip := range m.clips {
		had = append(had, NextStep{Request: clip})
	}
	for _, idea := range ideas {
		step := idea.step()
		if step.Label == "" || !idea.fits(m.silent) || len(idea.Beats) > most ||
			slices.ContainsFunc(had, func(other NextStep) bool {
				return prompts.MenuKey(other.Label) == prompts.MenuKey(step.Label) || Overlap(other.Request, step.Request, nil) >= sameIdea
			}) {
			continue
		}
		kept, had = append(kept, step), append(had, step)
	}
	return kept
}

// more asks for the ideas a reply left short of a menu, of which usable can be used.
func (m *motionAsk) more(usable int) string {
	return fmt.Sprintf("Only %d of your ideas can be used: the others hold too many events, only move the camera or say nothing of it, have someone speak in a clip without sound, or repeat an idea. Write %d new ones with %s beats each.",
		usable, motionIdeasCount-usable, m.count())
}
