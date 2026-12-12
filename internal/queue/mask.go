package queue

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	_ "image/jpeg"
	"image/png"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// An image job's mask is a data URL of a picture the size of its first reference, painted white
// where the model repaints and black where it keeps the picture, as the composer's mask editor
// draws it. Radiance's edits take the opposite form, repainting where the mask is transparent.

// inpaints reports whether a model's card says its edits take a mask: an edit model whose card
// says so, as models that edit by instruction only refuse masks.
func inpaints(m radiance.Model) bool {
	c := m.Capabilities
	return c.ImageEdit && c.ImageMask != nil && *c.ImageMask
}

func decodeMask(raw json.RawMessage) (image.Image, error) {
	var url string
	if json.Unmarshal(raw, &url) != nil {
		return nil, fmt.Errorf("%w: a mask is an image data URL", ErrInvalidJob)
	}
	header, data, ok := strings.Cut(url, ",")
	if !ok || !strings.HasPrefix(header, "data:image/") || !strings.HasSuffix(header, ";base64") {
		return nil, fmt.Errorf("%w: a mask is an image data URL", ErrInvalidJob)
	}
	decoded, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil, fmt.Errorf("%w: a mask is an image data URL", ErrInvalidJob)
	}
	mask, _, err := image.Decode(bytes.NewReader(decoded))
	if err != nil {
		return nil, fmt.Errorf("%w: the mask is not a PNG or JPEG image", ErrInvalidJob)
	}
	return mask, nil
}

// validateMask checks a job's mask against its model's card and its first reference's size.
func (q *Queue) validateMask(ctx context.Context, account int64, job store.Job, params map[string]json.RawMessage) error {
	raw, ok := params["mask"]
	if !ok {
		return nil
	}
	if job.Route() != "image" {
		return fmt.Errorf("%w: only image edits take a mask", ErrInvalidJob)
	}
	card, seen, err := q.knownCard(ctx, job.Model)
	if err != nil {
		return err
	}
	if seen && !inpaints(card) {
		return fmt.Errorf("%w: this model can't paint within a mask", ErrInvalidJob)
	}
	mask, err := decodeMask(raw)
	if err != nil {
		return err
	}
	if len(job.References) == 0 {
		return fmt.Errorf("%w: a mask needs the picture it covers as the first reference", ErrInvalidJob)
	}
	picture, err := q.db.Media(ctx, account, job.References[0].ID)
	if err != nil {
		return ErrReference
	}
	if size := mask.Bounds().Size(); size.X != picture.Width || size.Y != picture.Height {
		return fmt.Errorf("%w: the mask must be %d×%d, the first reference's size", ErrInvalidJob, picture.Width, picture.Height)
	}
	return nil
}

// radianceMask turns a Studio mask into Radiance's: transparent where it was painted white,
// resized to size when the first reference was shrunk to the model's largest output.
func radianceMask(raw json.RawMessage, size image.Point) (json.RawMessage, error) {
	mask, err := decodeMask(raw)
	if err != nil {
		return nil, err
	}
	bounds := mask.Bounds()
	out := image.NewNRGBA(image.Rect(0, 0, size.X, size.Y))
	for y := 0; y < size.Y; y++ {
		for x := 0; x < size.X; x++ {
			sx := bounds.Min.X + x*bounds.Dx()/size.X
			sy := bounds.Min.Y + y*bounds.Dy()/size.Y
			painted := color.GrayModel.Convert(mask.At(sx, sy)).(color.Gray).Y
			out.SetNRGBA(x, y, color.NRGBA{A: 255 - painted})
		}
	}
	var data bytes.Buffer
	if err := png.Encode(&data, out); err != nil {
		return nil, err
	}
	return json.Marshal(map[string]string{"image_url": "data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes())})
}
