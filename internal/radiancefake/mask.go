package radiancefake

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	pngcodec "image/png"
	"net/http"
)

// MaskModel masks a picture's subject, like u2netp.
const MaskModel = "fixture-u2netp"

var maskCard = card{ID: MaskModel, Object: "model", State: "resident", Capabilities: map[string]any{"image_mask": true}}

// mask answers /v1/images/mask as Radiance does, with a grey mask the picture's size that marks
// its middle half as the subject.
func mask(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		problem(w, http.StatusBadRequest, "expected a multipart form")
		return
	}
	if r.FormValue("model") != MaskModel {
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
	for y := source.Height / 4; y < source.Height*3/4; y++ {
		for x := source.Width / 4; x < source.Width*3/4; x++ {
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
