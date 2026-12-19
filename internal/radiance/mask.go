package radiance

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

// Mask is a grey PNG mask of a picture's subject, white where the subject is, from a model whose
// card states image_mask.
func (c *Client) Mask(ctx context.Context, model string, picture []byte, mime string) ([]byte, error) {
	// A cold model loads first, without keepalives.
	ctx, cancel := context.WithTimeout(context.WithValue(ctx, patientKey{}, true), loadWait)
	defer cancel()
	body, contentType, err := upscaleForm("image", "image", mime, bytes.NewReader(picture), [2]string{"model", model})
	if err != nil {
		return nil, err
	}
	t := timing{start: time.Now()}
	response, err := c.send(ctx, http.MethodPost, "/v1/images/mask", contentType, body)
	c.sample(ctx, model, "mask", t, err)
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
		return nil, errors.New("Radiance returned no mask")
	}
	return base64.StdEncoding.DecodeString(out.Data[0].Base64)
}
