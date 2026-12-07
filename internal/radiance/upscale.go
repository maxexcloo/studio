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

// UpscaleImage restores a PNG at scale (one of the card's upscale_scales) and resizes it to
// outscale times the source, answering once the image is done. The multipart fields and the
// data[0].b64_json answer are provisional until Radiance ships upstream #909's edits upscaling.
func (c *Client) UpscaleImage(ctx context.Context, model string, png []byte, scale int, outscale float64) ([]byte, error) {
	// A cold model loads first, and a large restoration takes minutes, without keepalives.
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), 30*time.Minute)
	defer cancel()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", multipart.FileContentDisposition("image", "image.png"))
	header.Set("Content-Type", "image/png")
	part, err := form.CreatePart(header)
	if err == nil {
		_, err = part.Write(png)
	}
	for _, field := range [][2]string{{"model", model}, {"scale", strconv.Itoa(scale)}, {"outscale", strconv.FormatFloat(outscale, 'f', -1, 64)}} {
		if err == nil {
			err = form.WriteField(field[0], field[1])
		}
	}
	if err == nil {
		err = form.Close()
	}
	if err != nil {
		return nil, err
	}
	response, err := c.send(ctx, http.MethodPost, "/v1/images/edits", form.FormDataContentType(), body.Bytes())
	if err != nil {
		return nil, err
	}
	defer response.Close()
	var out struct {
		Data []struct {
			Base64 string `json:"b64_json"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response, 1<<30)).Decode(&out); err != nil {
		return nil, err
	}
	if len(out.Data) == 0 || out.Data[0].Base64 == "" {
		return nil, errors.New("Radiance returned no upscaled image")
	}
	return base64.StdEncoding.DecodeString(out.Data[0].Base64)
}
