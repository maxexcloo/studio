package radiancefake

import (
	"bytes"
	"encoding/base64"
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
	// VideoRestorationModel also upscales clips, like SeedVR2, and makes at most 2048×2048.
	VideoRestorationModel = "fixture-seedvr2"
)

// The card keys are provisional, from upstream #909.
var restorationCards = []card{
	{RestorationModel, "model", "resident", map[string]any{
		"image_upscale": true, "upscale_scales": []int{1, 2, 4}, "upscale_scale": 4, "image_max_output_pixels": 16 << 20}},
	{VideoRestorationModel, "model", "resident", map[string]any{
		"image_upscale": true, "upscale_scales": []int{1, 2, 4}, "upscale_scale": 2, "image_max_output_pixels": 2048 * 2048}},
}

// upscaleImage answers a multipart /v1/images/edits upscale at once, as Radiance does for an
// upscaler: it restores at scale, one of the card's, then resizes to outscale times the source.
func upscaleImage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		problem(w, http.StatusBadRequest, "expected a multipart form")
		return
	}
	model := r.FormValue("model")
	i := slices.IndexFunc(restorationCards, func(c card) bool { return c.ID == model })
	switch {
	case i >= 0:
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
	capabilities := restorationCards[i].Capabilities
	scale, err := strconv.Atoi(r.FormValue("scale"))
	if err != nil || !slices.Contains(capabilities["upscale_scales"].([]int), scale) {
		problem(w, http.StatusBadRequest, "expected a scale the model restores at")
		return
	}
	outscale, err := strconv.ParseFloat(r.FormValue("outscale"), 64)
	if err != nil || outscale <= 0 || outscale > float64(scale) {
		problem(w, http.StatusBadRequest, "expected an outscale up to the scale")
		return
	}
	if source.Width*source.Height*scale*scale > capabilities["image_max_output_pixels"].(int) {
		problem(w, http.StatusBadRequest, "the restoration exceeds the model's pixel limit")
		return
	}
	width, height := int(math.Round(float64(source.Width)*outscale)), int(math.Round(float64(source.Height)*outscale))
	var result bytes.Buffer
	if err := pngcodec.Encode(&result, image.NewGray(image.Rect(0, 0, width, height))); err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	respond(w, http.StatusOK, map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(result.Bytes())}}})
}
