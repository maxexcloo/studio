package plugin

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/remote"
	"github.com/maxexcloo/studio/internal/store"
)

// AmericanEnglish tells every prompt writer how to spell prompt text for generation models.
const AmericanEnglish = "Use American English spelling for English prompt text (color, gray, center). Keep quoted text and any requested language exactly as given."

const describeInstruction = "Write one text-to-image prompt that would recreate this image: the subject, setting, composition, lighting and visual style, in a sentence or two. Return only the prompt.\n" + AmericanEnglish

// maxRemoteImage caps a remote picture Studio downloads to describe.
const maxRemoteImage = 8 << 20

// DescribeRemoteImage downloads a picture from an allowed host and has the vision model write a
// prompt that recreates it. It answers the request itself when it can't, and reports false.
func (s Services) DescribeRemoteImage(w http.ResponseWriter, r *http.Request, a store.Account, client *remote.Client,
	hosts []string, visionModel, link string) (string, bool) {
	switch {
	case !a.Access.Features["promptAssistant"]:
		Problem(w, http.StatusForbidden, "Prompt assistant access required")
		return "", false
	case s.Radiance == nil || visionModel == "":
		Problem(w, http.StatusServiceUnavailable, "Image descriptions are unavailable")
		return "", false
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if err := s.Store.CheckModel(ctx, a, visionModel); err != nil {
		if errors.Is(err, store.ErrForbidden) || errors.Is(err, store.ErrModelAccess) {
			Problem(w, http.StatusForbidden, "Vision model access required")
		} else {
			Internal(w, err)
		}
		return "", false
	}
	body, err := client.Download(ctx, link, hosts)
	if err != nil {
		Problem(w, http.StatusBadGateway, "Could not download the image")
		return "", false
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, maxRemoteImage+1))
	switch {
	case err != nil:
		Problem(w, http.StatusBadGateway, "Could not download the image")
		return "", false
	case len(data) > maxRemoteImage:
		Problem(w, http.StatusRequestEntityTooLarge, "The image is larger than 8 MB")
		return "", false
	}
	mime := http.DetectContentType(data)
	if mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" {
		Problem(w, http.StatusUnsupportedMediaType, "Choose a PNG, JPEG or WebP image")
		return "", false
	}
	prompt, err := s.Radiance.Vision(ctx, visionModel, describeInstruction, []string{"data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)})
	if err != nil {
		Problem(w, http.StatusBadGateway, "Radiance could not describe the image")
		return "", false
	}
	return strings.TrimSpace(prompt), true
}
