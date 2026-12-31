package generation

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func checkMask(args Request) error {
	if args.Mask != "subject" && args.Mask != "background" || args.Kind != "image" || len(args.References) == 0 {
		return invalid("choose a mask of subject or background, for an image with a reference")
	}
	return nil
}

// paintMask paints the first reference's subject, or everything but it, as a job's mask: a data URL of
// a picture its size, white where the model repaints.
func (s Service) paintMask(ctx context.Context, a accounts.Account, args Request) (string, error) {
	item, err := s.Store.Items.Media(ctx, a.ID, args.References[0])
	if err != nil || item.Kind != "image" || item.Width <= 0 || item.Height <= 0 {
		return "", failures.ErrReference
	}
	file, err := s.Media.Open(item, false)
	if err != nil {
		return "", err
	}
	defer file.Close()
	picture, err := io.ReadAll(file)
	if err != nil {
		return "", err
	}
	grey, err := s.Radiance.SubjectMask(ctx, s.Store.Models, a, picture, item.MIME)
	if errors.Is(err, radiance.ErrNoMaskModel) {
		return "", invalid("no model here can find a picture's subject, so mask isn't available")
	}
	if errors.Is(err, radiance.ErrMaskModelGone) {
		return "", invalid(err.Error())
	}
	if err != nil {
		return "", err
	}
	subject, err := png.Decode(bytes.NewReader(grey))
	if err != nil {
		return "", err
	}
	bounds := subject.Bounds()
	out := image.NewGray(image.Rect(0, 0, item.Width, item.Height))
	for y := range item.Height {
		for x := range item.Width {
			v := color.GrayModel.Convert(subject.At(bounds.Min.X+x*bounds.Dx()/item.Width, bounds.Min.Y+y*bounds.Dy()/item.Height)).(color.Gray).Y
			if args.Mask == "background" {
				v = 255 - v
			}
			out.SetGray(x, y, color.Gray{Y: v})
		}
	}
	var data bytes.Buffer
	if err := png.Encode(&data, out); err != nil {
		return "", err
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes()), nil
}
