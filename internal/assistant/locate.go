package assistant

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// Fix This (#4972): a person names a fault, the vision model says where it is, and a masked edit
// repairs only that place. Studio never looks for faults itself, as a trial found the model invents
// most of them, and never repairs a place the person hasn't seen, as the model can be wrong. A cloud
// model looks three times at once and the answer the others agree with is kept, as a single look
// marks the wrong thing or far too much now and then, by chance. A Radiance one looks once, as three
// would queue on its card. The edit model is told what to change, never what the place shows: given a
// description it left a misspelt word as it was and drew what is around a fault again. Every model
// whose card takes a mask edits by instruction, reading the picture itself.

const (
	// MaxFault is the longest fault a person may name.
	MaxFault = 500
	// maxRepair is the longest prompt a repair takes.
	maxRepair = 2000
	// placeEdge is the long edge of the picture the vision model finds a fault in: a hand is a few
	// pixels of a thumbnail.
	placeEdge = 1536
	// mostOfPicture is the share of the picture from which a place is no place at all.
	mostOfPicture = 0.7
	// placeMargin widens a place by this share of its size on each side, for the repair to blend in,
	// and leastMargin is the least it widens by, in thousandths of the picture.
	placeMargin, leastMargin = 0.12, 30
	// softEdge is how far a repair blends either side of its place's edge, as a share of the
	// picture's shorter side: half leastMargin, so the faulty thing itself is wholly painted again.
	// mostSoft is the composer's most, in pixels. softness.ts has the same two.
	softEdge, mostSoft = 0.015, 64
	// looks is how many times a cloud model looks for a fault, and agreeing the least overlap, as
	// intersection over union, at which two looks mean the same place.
	looks, agreeing = 3, 0.3
	// lateLook is how long a look still out may take once two agree.
	lateLook = 1500 * time.Millisecond
)

// Area is a rectangle of a picture, its edges in percent of the picture's width and height from the
// top left corner.
type Area struct {
	Left   float64 `json:"left"`
	Top    float64 `json:"top"`
	Right  float64 `json:"right"`
	Bottom float64 `json:"bottom"`
}

// valid reports whether the area lies within a picture and holds some of it.
func (r Area) valid() bool {
	return r.Left >= 0 && r.Top >= 0 && r.Right <= 100 && r.Bottom <= 100 && r.Left < r.Right && r.Top < r.Bottom
}

// mask paints the area as a job's mask: a data URL of a picture this size, white where the model repaints.
func (r Area) mask(width, height int) (string, error) {
	x := func(v float64) int { return int(math.Round(v / 100 * float64(width))) }
	y := func(v float64) int { return int(math.Round(v / 100 * float64(height))) }
	out := image.NewGray(image.Rect(0, 0, width, height))
	place := image.Rect(x(r.Left), y(r.Top), max(x(r.Right), x(r.Left)+1), max(y(r.Bottom), y(r.Top)+1))
	draw.Draw(out, place, image.NewUniform(color.White), image.Point{}, draw.Src)
	var data bytes.Buffer
	if err := png.Encode(&data, out); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes()), nil
}

// softness is the feather a repair of an item takes, in pixels of the picture a run reads: its
// upscale's where it shows one.
func softness(item items.Media) int64 {
	side := float64(min(item.Width, item.Height))
	if item.UpscaleWidth > 0 && item.Width > 0 {
		side *= float64(item.UpscaleWidth) / float64(item.Width)
	}
	return int64(min(max(math.Round(side*softEdge), 1), mostSoft))
}

// box is a place as the vision model gives it, in thousandths of the picture; an edge it leaves out is nil.
type box struct{ Left, Top, Right, Bottom *float64 }

// edges are a box's edges cut to the picture; ok is false where it holds none of it.
func (b *box) edges() (left, top, right, bottom float64, ok bool) {
	if b == nil || b.Left == nil || b.Top == nil || b.Right == nil || b.Bottom == nil {
		return 0, 0, 0, 0, false
	}
	left, top, right, bottom = inPicture(*b.Left), inPicture(*b.Top), inPicture(*b.Right), inPicture(*b.Bottom)
	return left, top, right, bottom, left < right && top < bottom
}

func inPicture(v float64) float64 { return min(max(v, 0), 1000) }

// size is how much of the picture a box holds, in square thousandths.
func (b *box) size() float64 {
	left, top, right, bottom, _ := b.edges()
	return (right - left) * (bottom - top)
}

// overlap is the intersection of two boxes that hold some of the picture over their union.
func (b *box) overlap(c *box) float64 {
	left, top, right, bottom, _ := b.edges()
	l, t, r, d, _ := c.edges()
	shared := max(min(right, r)-max(left, l), 0) * max(min(bottom, d)-max(top, t), 0)
	return shared / (b.size() + c.size() - shared)
}

// place is a box as an area with a margin, cut to the picture, or why it is none.
func (b *box) place() (*Area, string) {
	left, top, right, bottom, ok := b.edges()
	if !ok {
		return nil, "Studio couldn't find that in the image"
	}
	wide, tall := right-left, bottom-top
	if wide*tall >= mostOfPicture*1000*1000 {
		return nil, "That covers nearly the whole image"
	}
	x, y := max(wide*placeMargin, leastMargin), max(tall*placeMargin, leastMargin)
	percent := func(v float64) float64 { return math.Round(inPicture(v)) / 10 }
	return &Area{percent(left - x), percent(top - y), percent(right + x), percent(bottom + y)}, ""
}

// KeepRest ends a repair: its margin is painted again with the fault, and the edit model leaves
// alone what it is told to.
const KeepRest = "Keep everything else exactly as it is."

// repairWords is a repair's prompt as the edit model takes it: the vision model's instruction, then
// KeepRest; empty without one.
func repairWords(repair string) string {
	repair = strings.TrimSpace(strings.TrimSuffix(MenuText(repair, maxRepair-len(KeepRest)-2), KeepRest))
	if repair == "" {
		return ""
	}
	if !strings.ContainsRune(".!?", rune(repair[len(repair)-1])) {
		repair += "."
	}
	return repair + " " + KeepRest
}

// sighting is one look's answer: where the fault is, nil where it saw none, and the instruction that puts it right.
type sighting struct {
	Box    *box   `json:"box"`
	Repair string `json:"repair"`
}

// agreed is the sighting whose box overlaps the others' most, the tighter of two alike, whole, as
// one's words never suit another's box; two is whether two sightings mean its place. A lone
// sighting stands, as there is nothing to hold it against. It has no box where two saw nothing or
// no two mean the same place.
func agreed(seen []sighting) (best sighting, two bool) {
	if len(seen) == 1 {
		return seen[0], false
	}
	most := 0.0
	for i, one := range seen {
		if _, _, _, _, ok := one.Box.edges(); !ok {
			continue
		}
		sum, same := 0.0, false
		for j, other := range seen {
			if _, _, _, _, ok := other.Box.edges(); !ok || i == j {
				continue
			}
			o := one.Box.overlap(other.Box)
			sum, same = sum+o, same || o >= agreeing
		}
		if same && (sum > most || sum == most && one.Box.size() < best.Box.size()) {
			best, two, most = one, true, sum
		}
	}
	return best, two
}

// unseen counts the sightings that hold no place.
func unseen(seen []sighting) (n int) {
	for _, one := range seen {
		if _, _, _, _, ok := one.Box.edges(); !ok {
			n++
		}
	}
	return n
}

// sighted reads a look's reply, or why there is none.
func sighted(reply string, err error) (out sighting, _ error) {
	if radiance.Declined(reply, err) {
		return out, cmp.Or(err, radiance.ErrRefused)
	}
	if err == nil {
		err = radiance.ReplyJSON(reply, &out)
	}
	if err == nil && strings.Contains(out.Repair, "{") {
		return out, errors.New("the repair repeats its pattern in place of what to put right")
	}
	return out, err
}

// sight looks for a fault and returns the answer to keep: what cloud looks agree on, whatever became
// of the rest, else a Radiance model's one look where the cloud is out or has no model for it.
func (s *Service) sight(ctx context.Context, a accounts.Account, instruction, picture string) (sighting, error) {
	type glance struct {
		call  context.Context
		reply string
		ok    bool
		err   error
	}
	looking, stop := context.WithCancel(radiance.WithJob(ctx, "inspect"))
	back := make(chan glance, looks)
	for range looks {
		// Each look is a call of its own, so that three at once don't count as retries.
		call, done := radiance.WithCall(looking)
		defer done()
		go func() {
			reply, ok, err := s.lookCloud(call, instruction, picture)
			back <- glance{call, reply, ok, err}
		}()
	}
	defer stop()
	var (
		seen            []sighting
		out             context.Context
		refused, failed error
		late            <-chan time.Time
	)
	for range looks {
		select {
		case <-late:
			best, _ := agreed(seen)
			return best, nil
		case g := <-back:
			if g.err == nil && !g.ok {
				out = cmp.Or(out, g.call)
				continue
			}
			one, err := sighted(g.reply, g.err)
			switch {
			case radiance.Declined("", err):
				refused = err
			case err != nil:
				failed = err
				if ctx.Err() == nil {
					slog.Warn("A look for Fix This failed", "error", err)
				}
			default:
				seen = append(seen, one)
			}
		}
		if unseen(seen) > 1 {
			return sighting{}, nil
		}
		if _, two := agreed(seen); two && late == nil {
			late = time.After(lateLook)
		}
	}
	switch {
	case len(seen) > 0:
		best, _ := agreed(seen)
		return best, nil
	case refused != nil:
		return sighting{}, refused
	case out != nil:
		// It finishes the call of a look the cloud couldn't answer.
		return sighted(s.lookLocal(out, a, instruction, picture))
	}
	return sighting{}, failed
}

// locateImage has the vision model find a named fault in an image and write the instruction that has
// an edit model put it right.
func (s *Service) locateImage(ctx context.Context, a accounts.Account, prompt, fault, picture string) Inspection {
	ctx = radiance.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	named, _ := json.Marshal(MenuText(fault, MaxFault))
	summary, _ := json.Marshal(MenuText(prompt, 2000))
	seen, err := s.sight(ctx, a, prompts.Lines(
		"A person says what is wrong with one part of this image. Find that part, and write the edit that puts it right.",
		`"box" is the whole of the faulty thing, not only the part that is wrong, drawn tightly: its edges from 0 to 1000 across from the left and down from the top. A thin or small thing goes in with all of what holds it, never cut partway; part of something large stops at a natural joint. Left and right are as seen in the image unless the words say whose. Where several parts fit, take the one that fits best. Where the image shows nothing the words could mean, "box" is null; never guess a place.`,
		`"repair" is the prompt that has an image model make that edit. `+prompts.Instruct+`. Write one sentence that says which thing it is by how it looks and where it is or what it does, never by a person's left or right, and what it becomes: "Redraw {the thing, and where it is} as {how it looks once right}, {what of its look stays}." Your own words take the place of every {...}. Say how it looks once right, not what is wrong with it, and what of its own look stays, such as its color, material and light.`,
		`For lettering, "repair" gives the wrong word as it is written there and the right one, both in quotes, then spells the right one letter by letter: "Change the word \"{wrong word}\" {where it is} to \"{right word}\", spelled {its letters, with a hyphen between each}, in {the lettering's own look}." Take the right word from the person's words, else from the image's prompt, else from what the lettering plainly means. Escape quotes inside the JSON as shown.`,
		`"repair" never mentions the box or the rest of the picture, which Studio says to keep. `+prompts.AmericanEnglish,
		prompts.Data("the person's words and the image's prompt"),
		prompts.JSON(`{"box": {"left": <0-1000>, "top": <0-1000>, "right": <0-1000>, "bottom": <0-1000>} or null, "repair": "<the instruction, or empty where box is null>"}`),
		"What is wrong: "+string(named), "The image's prompt: "+string(summary)), picture)
	switch {
	case errors.Is(err, ErrNoVision):
		return Inspection{Status: "unavailable", Reason: "No model can read images right now"}
	case radiance.Declined("", err):
		return Inspection{Status: "unavailable", Reason: "The vision model declined to read this image"}
	case err != nil:
		slog.Warn("Fix This found no place", "error", err)
		return Inspection{Status: "unavailable", Reason: "Studio could not read this image right now"}
	}
	out := Inspection{Status: "found", Repair: repairWords(seen.Repair)}
	if out.Area, out.Reason = seen.Box.place(); out.Area == nil {
		out.Status = "not-found"
	}
	return out
}
