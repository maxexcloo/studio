package assistant

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"log/slog"
	"math"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// softEdge is how far a repair (seeing.Reader.Place) blends either side of its place's edge, as a share of the
// picture's shorter side: half the least margin its place gets, so the faulty thing itself is wholly painted again.
// mostSoft is the composer's most, in pixels. softness.ts has the same two.
const softEdge, mostSoft = 0.015, 64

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

// locateImage finds a named fault in an image, with the instruction that has an edit model put it right.
func (s *Service) locateImage(ctx context.Context, a accounts.Account, prompt, fault, picture string) Inspection {
	ctx = asking.WithUncensored(s.WriteFor(ctx, a), a.Access.Features["uncensoredModels"])
	place, err := s.reader(a).Place(ctx, prompt, fault, picture)
	switch {
	case errors.Is(err, choosing.ErrNoVision):
		return Inspection{Status: "unavailable", Reason: "No model can read images right now"}
	case asking.Declined("", err):
		return Inspection{Status: "unavailable", Reason: "The vision model declined to read this image"}
	case err != nil:
		slog.Warn("Fix This found no place", "error", err)
		return Inspection{Status: "unavailable", Reason: "Studio could not read this image right now"}
	case place.Area == nil:
		return Inspection{Status: "not-found", Reason: place.Missing, Repair: place.Repair}
	}
	return Inspection{Status: "found", Area: new(Area(*place.Area)), Repair: place.Repair}
}
