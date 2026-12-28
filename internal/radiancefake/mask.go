package radiancefake

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	pngcodec "image/png"
	"net/http"
)

// MaskModel masks a picture's subject, like u2netp, and FineMaskModel, listed after it, like BEN2.
const (
	MaskModel     = "fixture-u2netp"
	FineMaskModel = "fixture-ben2"
)

var maskCards = []card{
	{ID: MaskModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_mask": true}},
	{ID: FineMaskModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_mask": true}},
}

// mask answers /v1/images/mask as Radiance does, with a grey mask the picture's size that marks
// its middle as the subject: half of each side from MaskModel, three quarters from FineMaskModel.
func mask(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		problem(w, http.StatusBadRequest, "expected a multipart form")
		return
	}
	margin := map[string]int{MaskModel: 4, FineMaskModel: 8}[r.FormValue("model")]
	if margin == 0 {
		problem(w, http.StatusNotFound, "no such mask model")
		return
	}
	if background := r.FormValue("background"); background != "" && background != "auto" && background != "transparent" {
		problem(w, http.StatusBadRequest, "expected background auto or transparent")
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
	out := image.NewGray(image.Rect(0, 0, source.Width, source.Height))
	for y := source.Height / margin; y < source.Height-source.Height/margin; y++ {
		for x := source.Width / margin; x < source.Width-source.Width/margin; x++ {
			out.SetGray(x, y, color.Gray{Y: 255})
		}
	}
	var result bytes.Buffer
	if err := pngcodec.Encode(&result, out); err != nil {
		problem(w, http.StatusInternalServerError, err.Error())
		return
	}
	respond(w, http.StatusOK, map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(result.Bytes())}}})
}
