package radiancefake

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	pngcodec "image/png"
	"math"
	"net/http"
	"slices"
	"strconv"
)

const (
	// RestorationModel upscales images, like Kandinsky ImageSR.
	RestorationModel = "fixture-imagesr"
	// VideoRestorationModel also upscales clips, like SeedVR2.
	VideoRestorationModel = "fixture-seedvr2"
)

var restorationCards = []card{
	{ID: RestorationModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_upscale": true, "video_upscale": false, "upscale_scales": []int{1, 2, 4},
		"upscale_scale": 4, "upscale_levels": 0, "upscale_steps": 1, "upscale_max_frames": 1}},
	{ID: VideoRestorationModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_upscale": true, "video_upscale": true, "upscale_scales": []int{1, 2, 4},
		"upscale_scale": 4, "upscale_levels": 0, "upscale_steps": 1, "upscale_max_frames": 8,
		"upscale_max_clip_side": 64, "upscale_clip_size_multiple": 4, "upscale_strength": true}},
}

// restoration is an upscaler's card, if model is one.
func restoration(model string) (map[string]any, bool) {
	i := slices.IndexFunc(restorationCards, func(c card) bool { return c.ID == model })
	if i < 0 {
		return nil, false
	}
	return restorationCards[i].Capabilities, true
}

// upscaleImage answers a multipart /v1/images/edits upscale at once, as Radiance does for an
// upscaler: it restores at scale, one of the card's, then resizes to outscale times the source.
func upscaleImage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		problem(w, http.StatusBadRequest, "expected a multipart form")
		return
	}
	model := r.FormValue("model")
	capabilities, upscaler := restoration(model)
	switch {
	case upscaler:
	case slices.ContainsFunc(models, func(c card) bool { return c.ID == model }):
		problem(w, http.StatusNotImplemented, "this model cannot upscale images")
		return
	default:
		problem(w, http.StatusNotFound, "no such upscale model")
		return
	}
	file, _, err := r.FormFile("image")
	if err != nil {
		problem(w, http.StatusBadRequest, "expected PNG, JPEG or WebP")
		return
	}
	defer file.Close()
	source, _, err := image.DecodeConfig(file)
	if err != nil {
		problem(w, http.StatusBadRequest, "expected PNG, JPEG or WebP")
		return
	}
	if r.FormValue("creativity") != "" || r.FormValue("level") != "" {
		problem(w, http.StatusBadRequest, "this model takes no creativity or level")
		return
	}
	if !validPriority(r.FormValue("priority")) {
		problem(w, http.StatusBadRequest, "expected an integer priority")
		return
	}
	scale, err := strconv.Atoi(r.FormValue("scale"))
	if err != nil || !slices.Contains(capabilities["upscale_scales"].([]int), scale) {
		problem(w, http.StatusBadRequest, "expected a scale the model restores at")
		return
	}
	outscale, err := strconv.ParseFloat(r.FormValue("outscale"), 64)
	if err != nil || outscale <= 0 || outscale > 16 {
		problem(w, http.StatusBadRequest, "expected an outscale in (0, 16]")
		return
	}
	if !validStrength(capabilities, r.FormValue("strength")) {
		problem(w, http.StatusBadRequest, "strength: expected 0 to 1 on a model that takes one")
		return
	}
	width, height := int(math.Round(float64(source.Width)*outscale)), int(math.Round(float64(source.Height)*outscale))
	var result bytes.Buffer
	if err := pngcodec.Encode(&result, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	respond(w, http.StatusOK, map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(result.Bytes())}},
		"output_format": "png", "size": fmt.Sprintf("%dx%d", width, height), "scale": scale})
}

// upscaleVideo checks a clip's upscale on /v1/videos as Radiance does, answering the size it makes:
// the fixture clip, 32x18, at scale.
func upscaleVideo(capabilities map[string]any, fields map[string]any, parts map[string]bool) (string, string) {
	scale, err := strconv.Atoi(fmt.Sprint(fields["scale"]))
	switch {
	case capabilities["video_upscale"] != true:
		return "", "this model cannot upscale videos"
	case !parts["input_reference"]:
		return "", "expected the clip as the input_reference file part"
	case fields["outscale"] != nil:
		return "", "a video upscale takes scale or size, not outscale"
	case err != nil || !slices.Contains(capabilities["upscale_scales"].([]int), scale):
		return "", "expected a scale the model restores at"
	case fields["strength"] != nil && !validStrength(capabilities, fmt.Sprint(fields["strength"])):
		return "", "strength: expected 0 to 1 on a model that takes one"
	}
	return fmt.Sprintf("%dx%d", 32*scale, 18*scale), ""
}

// validStrength says whether an upscale's optional strength is one its model's card takes.
func validStrength(capabilities map[string]any, value string) bool {
	if value == "" {
		return true
	}
	strength, err := strconv.ParseFloat(value, 64)
	return err == nil && strength >= 0 && strength <= 1 && capabilities["upscale_strength"] == true
}

// validPriority says whether a request's optional priority is an integer.
func validPriority(value any) bool {
	if value == nil || value == "" {
		return true
	}
	_, err := strconv.Atoi(fmt.Sprint(value))
	return err == nil
}
