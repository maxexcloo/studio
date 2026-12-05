package queue

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

func video(t *testing.T, card string) videoInputs {
	t.Helper()
	var model radiance.Model
	if err := json.Unmarshal([]byte(card), &model.Capabilities); err != nil {
		t.Fatal(err)
	}
	return videoInputsOf(model)
}

func TestVideoReferencesFollowTheCard(t *testing.T) {
	for _, c := range []struct {
		card, want string
		roles      []string
	}{
		// Today's cards say neither: keyframes are inferred from reference images.
		{`{}`, "input_reference", []string{"start"}},
		{`{"video_max_ref_images":2}`, "first_frame last_frame", []string{"start", "end"}},
		{`{"video_max_ref_images":2}`, "ref_image_1 ref_image_2", []string{"reference", "reference"}},
		// Cards that say so.
		{`{"video_keyframes":true}`, "first_frame last_frame", []string{"start", "end"}},
		{`{"video_keyframes":false,"video_max_ref_images":2,"video_image_cond":true}`, "input_reference", []string{"start"}},
		{`{"video_keyframes":false,"video_max_ref_images":2}`, "ref_image_1", []string{"reference"}},
		{`{"video_image_cond":true}`, "input_reference", []string{"start"}},
	} {
		fields, err := referenceFields("video", c.roles, video(t, c.card))
		if got := strings.Join(fields, " "); err != nil || got != c.want {
			t.Errorf("%s %v: %q %v, want %q", c.card, c.roles, got, err, c.want)
		}
	}
	for _, c := range []struct {
		card  string
		roles []string
	}{
		{`{"video_image_cond":false}`, []string{"start"}},
		{`{"video_keyframes":false,"video_max_ref_images":2}`, []string{"end"}},
		{`{}`, []string{"end"}},
		{`{"video_max_ref_images":2}`, []string{"start", "reference"}},
	} {
		if _, err := referenceFields("video", c.roles, video(t, c.card)); !errors.Is(err, ErrInvalidJob) {
			t.Errorf("%s %v was not refused: %v", c.card, c.roles, err)
		}
	}
}

func TestRadianceMaskRepaintsWherePaintedWhite(t *testing.T) {
	painted := image.NewGray(image.Rect(0, 0, 2, 1))
	painted.SetGray(0, 0, color.Gray{Y: 255})
	var data bytes.Buffer
	if err := png.Encode(&data, painted); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal("data:image/png;base64," + base64.StdEncoding.EncodeToString(data.Bytes()))
	sent, err := radianceMask(raw)
	if err != nil {
		t.Fatal(err)
	}
	var field struct {
		URL string `json:"image_url"`
	}
	if err := json.Unmarshal(sent, &field); err != nil {
		t.Fatal(err)
	}
	mask, err := decodeMask(json.RawMessage(strconv.Quote(field.URL)))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, a := mask.At(0, 0).RGBA(); a != 0 {
		t.Fatalf("the painted pixel is repainted: alpha %d", a)
	}
	if _, _, _, a := mask.At(1, 0).RGBA(); a != 0xffff {
		t.Fatalf("the unpainted pixel is kept: alpha %d", a)
	}
}
