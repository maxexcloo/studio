package radiance

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// ErrNoMaskModel says Radiance lists no model that masks a picture's subject.
var ErrNoMaskModel = errors.New("Radiance has no mask model")

// SubjectMask is Mask from the first mask model Radiance lists.
func (c *Client) SubjectMask(ctx context.Context, db *store.Store, account store.Account, picture []byte, mime string) ([]byte, error) {
	models, err := c.Catalogue(ctx, db, account)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(models, func(m Model) bool { return m.Capabilities.Mask })
	if i < 0 {
		return nil, ErrNoMaskModel
	}
	return c.Mask(ctx, models[i].ID, picture, mime)
}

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
