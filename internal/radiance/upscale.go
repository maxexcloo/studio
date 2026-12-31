package radiance

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"time"
)

// maxImageResponse caps JSON image/mask payloads from Radiance (base64 PNG inside JSON).
const maxImageResponse = 128 << 20

// UpscaleImage restores a PNG at scale (one of the card's upscale_scales) and resizes it to
// outscale times the source, blending the source back in below a strength of 1; nil sends none.
// Radiance answers once the image is done, waiting while it is busy.
func (c *Client) UpscaleImage(ctx context.Context, model string, png []byte, scale int, outscale float64, strength *float64) ([]byte, error) {
	// A cold model loads first, and a large restoration takes minutes, without keepalives.
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), 30*time.Minute)
	defer cancel()
	body, contentType, err := upscaleForm("image", "image.png", "image/png", bytes.NewReader(png),
		append(upscaleFields(ctx, strength), [2]string{"model", model}, [2]string{"scale", strconv.Itoa(scale)},
			[2]string{"outscale", strconv.FormatFloat(outscale, 'f', -1, 64)}, [2]string{"output_format", "png"})...)
	if err != nil {
		return nil, err
	}
	response, err := c.send(ctx, http.MethodPost, "/v1/images/edits", contentType, body)
	if err != nil {
		return nil, err
	}
	defer response.Close()
	var out struct {
		Data []struct {
			Base64 string `json:"b64_json"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response, maxImageResponse)).Decode(&out); err != nil {
		return nil, err
	}
	if len(out.Data) == 0 || out.Data[0].Base64 == "" {
		return nil, errors.New("Radiance returned no upscaled image")
	}
	return base64.StdEncoding.DecodeString(out.Data[0].Base64)
}

// StartVideoUpscale queues a clip's upscale at scale and strength, as UpscaleImage takes it, which
// then runs as any video job does.
func (c *Client) StartVideoUpscale(ctx context.Context, model string, clip io.Reader, mime string, scale int, strength *float64) (Video, error) {
	ctx = context.WithValue(ctx, patientKey{}, true)
	var v Video
	body, contentType, err := upscaleForm("input_reference", "clip", mime, clip,
		append(upscaleFields(ctx, strength), [2]string{"model", model}, [2]string{"scale", strconv.Itoa(scale)})...)
	if err != nil {
		return v, err
	}
	response, err := c.send(ctx, http.MethodPost, "/v1/videos", contentType, body)
	return v, decodeBody(response, err, &v)
}

// upscaleFields are the form's priority, sent only for background work, and its strength, sent only
// where one was chosen.
func upscaleFields(ctx context.Context, strength *float64) [][2]string {
	var fields [][2]string
	if p := Priority(ctx); p != 0 {
		fields = append(fields, [2]string{"priority", strconv.Itoa(p)})
	}
	if strength != nil {
		fields = append(fields, [2]string{"strength", strconv.FormatFloat(*strength, 'f', -1, 64)})
	}
	return fields
}

// upscaleForm is a multipart form of one file part and text fields.
func upscaleForm(name, filename, mime string, file io.Reader, fields ...[2]string) ([]byte, string, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", multipart.FileContentDisposition(name, filename))
	header.Set("Content-Type", mime)
	part, err := form.CreatePart(header)
	if err == nil {
		_, err = io.Copy(part, file)
	}
	for _, field := range fields {
		if err == nil {
			err = form.WriteField(field[0], field[1])
		}
	}
	if err == nil {
		err = form.Close()
	}
	return body.Bytes(), form.FormDataContentType(), err
}
