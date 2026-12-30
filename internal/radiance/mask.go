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

	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/models"
)

// ErrNoMaskModel says Radiance lists no model that masks a picture's subject.
var ErrNoMaskModel = errors.New("Radiance has no mask model")

// ErrMaskModelGone says Radiance doesn't list the chosen mask model. Another never stands in for it,
// as its masks may be worse.
var ErrMaskModelGone = errors.New("The mask model chosen in Administration isn't available")

// SetMaskModel sets the mask model, models.mask, as an administrator saves it; empty takes
// DefaultMaskModel.
func (c *Client) SetMaskModel(model string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.maskModel = model
}

// DefaultMaskModel is the first mask model listed, or empty without one. A mask model's card states
// image_mask and nothing of how good its masks are, so Studio ranks none.
func DefaultMaskModel(models []Model) string {
	i := slices.IndexFunc(models, func(m Model) bool { return m.Capabilities.Mask })
	if i < 0 {
		return ""
	}
	return models[i].ID
}

// SubjectMask is Mask from the chosen mask model, else DefaultMaskModel.
func (c *Client) SubjectMask(ctx context.Context, db *models.Store, account accounts.Account, picture []byte, mime string) ([]byte, error) {
	models, err := c.Catalogue(ctx, db, account)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	model := c.maskModel
	c.mu.Unlock()
	if model == "" {
		if model = DefaultMaskModel(models); model == "" {
			return nil, ErrNoMaskModel
		}
	} else if !slices.ContainsFunc(models, func(m Model) bool { return m.ID == model && m.Capabilities.Mask }) {
		return nil, ErrMaskModelGone
	}
	return c.Mask(ctx, model, picture, mime)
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
