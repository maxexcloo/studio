package chat

import (
	"bytes"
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

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Fix This (#4972): a person names a fault, the vision model says where it is, and a masked edit
// repairs only that place. Studio never looks for faults itself, as a trial found the model invents
// most of them, and never repairs a place the person hasn't seen, as the model can be wrong.

const (
	// maxFault is the longest fault a person may name.
	maxFault = 500
	// maxRepair is the longest prompt that says what a repaired place shows, and maxAround the
	// longest part of it that says what else is there.
	maxRepair, maxAround = 2000, 400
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
func softness(item store.Media) int64 {
	side := float64(min(item.Width, item.Height))
	if item.UpscaleWidth > 0 && item.Width > 0 {
		side *= float64(item.UpscaleWidth) / float64(item.Width)
	}
	return int64(min(max(math.Round(side*softEdge), 1), mostSoft))
}

// box is a place as the vision model gives it, in thousandths of the picture; an edge it leaves out is nil.
type box struct{ Left, Top, Right, Bottom *float64 }

// place is a box as an area with a margin, cut to the picture, or why it is none.
func (b *box) place() (*Area, string) {
	const unseen, whole = "Studio couldn't find that in the image", "That covers nearly the whole image"
	if b == nil || b.Left == nil || b.Top == nil || b.Right == nil || b.Bottom == nil {
		return nil, unseen
	}
	cut := func(v float64) float64 { return min(max(v, 0), 1000) }
	left, top, right, bottom := cut(*b.Left), cut(*b.Top), cut(*b.Right), cut(*b.Bottom)
	wide, tall := right-left, bottom-top
	if wide <= 0 || tall <= 0 {
		return nil, unseen
	}
	if wide*tall >= mostOfPicture*1000*1000 {
		return nil, whole
	}
	x, y := max(wide*placeMargin, leastMargin), max(tall*placeMargin, leastMargin)
	percent := func(v float64) float64 { return math.Round(cut(v)) / 10 }
	return &Area{percent(left - x), percent(top - y), percent(right + x), percent(bottom + y)}, ""
}

// repairWords is a repair's prompt: the thing put right, then what else its place holds. All of the
// place is painted again, so whatever goes unnamed there is lost.
func repairWords(repair, around string) string {
	repair, around = menuText(repair, maxRepair), menuText(around, maxAround)
	if repair == "" || around == "" {
		return repair
	}
	if !strings.ContainsRune(".!?", rune(repair[len(repair)-1])) {
		repair += "."
	}
	return menuText(repair+" "+around, maxRepair)
}

// locateImage has the vision model find a named fault in an image and say what its place should
// show: the thing put right, and what is around it as it is now.
func (s *service) locateImage(ctx context.Context, a store.Account, prompt, fault, picture string) inspection {
	ctx = radiance.WithUncensored(s.PreferUncensored(ctx, a), a.Access.Features["uncensoredModels"])
	named, _ := json.Marshal(menuText(fault, maxFault))
	summary, _ := json.Marshal(menuText(prompt, 2000))
	reply, err := s.look(ctx, a, prompts.Lines(
		"A person says what is wrong with one part of this image. Find that part, and say how it should look once repaired.",
		`"box" is the whole faulty thing (the whole hand, not one finger), drawn tightly: its edges from 0 to 1000 across from the left and down from the top. A thin or small thing goes in with all of what holds it, never cut partway (a flag with its pole from top to bottom, a lamp with its post); part of something large stops at a natural joint (a hand at the wrist). Left and right are as seen in the image unless the words say whose. Where several parts fit, take the one that fits best. Where the image shows nothing the words could mean, "box" is null; never guess a place.`,
		`"repair" is one sentence in American English describing only what that part shows once it is right: the thing, its position, and the material, light and style around it.`,
		`"around" is one or two short sentences in American English, at most 40 words, on what else shows in and just around the box, exactly as it is now and where: what carries on past an edge (a pole that continues below, an arm from the lower left) and what is beside or behind it (a stone wall on the right, plain blue sky). Say only what you see, and leave out the faulty thing. An empty string where there is nothing else.`,
		`Neither "repair" nor "around" mentions the box, the fault, an edit or a repair.`,
		prompts.Data("the person's words and the image's prompt"),
		prompts.JSON(`{"box": {"left": <0-1000>, "top": <0-1000>, "right": <0-1000>, "bottom": <0-1000>} or null, "repair": "<what that part shows>", "around": "<what else is there, or empty>"}`),
		"What is wrong: "+string(named), "The image's prompt: "+string(summary)), picture)
	var outcome struct {
		Box    *box   `json:"box"`
		Repair string `json:"repair"`
		Around string `json:"around"`
	}
	switch {
	case errors.Is(err, errNoVision):
		return inspection{Status: "unavailable", Reason: "No model can read images right now"}
	case radiance.Declined(reply, err):
		return inspection{Status: "unavailable", Reason: "The vision model declined to read this image"}
	case err == nil:
		err = radiance.ReplyJSON(reply, &outcome)
	}
	if err != nil {
		slog.Warn("Fix This found no place", "error", err)
		return inspection{Status: "unavailable", Reason: "Studio could not read this image right now"}
	}
	out := inspection{Status: "found", Repair: repairWords(outcome.Repair, outcome.Around)}
	if out.Area, out.Reason = outcome.Box.place(); out.Area == nil {
		out.Status = "not-found"
	}
	return out
}
