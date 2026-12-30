package jobrequest

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/failures"
)

var UpscaleTargets = []int{2048, 4096}

// Upscale is an upscale job's request; the job's parentId is the image or clip it upscales.
type Upscale struct {
	// Target is an image's long side to reach, one of UpscaleTargets; without one, Scale is how
	// many times the image or clip grows, 2 (the default) or 4.
	Target int `json:"target,omitempty"`
	Scale  int `json:"scale,omitempty"`
	// Strength is the share of the upscaled pixels over the resized source's, 0 to 1; unset is 1.
	Strength *float64 `json:"strength,omitempty"`
}

// Factor is how many times an upscale without a target grows its source.
func (r Upscale) Factor() int { return cmp.Or(r.Scale, 2) }

// AfterSize is a draft then upscale's size as an upscale request: "2x" or "4x" grows the image that
// many times, a long side such as "2048" reaches it, and none is 2×.
func AfterSize(size string) (Upscale, error) {
	var in Upscale
	var err error
	if scale, ok := strings.CutSuffix(size, "x"); ok {
		in.Scale, err = strconv.Atoi(scale)
	} else if size != "" {
		in.Target, err = strconv.Atoi(size)
	}
	if err != nil || in.Scale != 0 && in.Scale != 2 && in.Scale != 4 || in.Target != 0 && !slices.Contains(UpscaleTargets, in.Target) {
		return in, failures.FieldError{Field: "request.upscaleSize", Err: fmt.Errorf("%w: choose an upscale size of 2x, 4x, 2048 or 4096", failures.ErrInvalidJob)}
	}
	return in, nil
}

func ReadUpscale(params map[string]json.RawMessage) (Upscale, error) {
	var request Upscale
	body, err := json.Marshal(params)
	if err != nil {
		return request, err
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil {
		return request, failures.FieldError{Field: "request", Err: fmt.Errorf("%w: an upscale takes only a target or a scale, and a strength", failures.ErrInvalidJob)}
	}
	switch {
	case request.Target != 0 && request.Scale != 0:
		return request, failures.FieldError{Field: "request.scale", Err: fmt.Errorf("%w: choose a target or a scale, not both", failures.ErrInvalidJob)}
	case request.Target != 0 && !slices.Contains(UpscaleTargets, request.Target):
		return request, failures.FieldError{Field: "request.target", Err: fmt.Errorf("%w: choose an upscale target of 2048 or 4096", failures.ErrInvalidJob)}
	case request.Scale != 0 && request.Scale != 2 && request.Scale != 4:
		return request, failures.FieldError{Field: "request.scale", Err: fmt.Errorf("%w: choose an upscale scale of 2 or 4", failures.ErrInvalidJob)}
	case !ValidStrength(request.Strength):
		return request, failures.FieldError{Field: "request.strength", Err: fmt.Errorf("%w: choose an upscale strength from 0 to 1", failures.ErrInvalidJob)}
	}
	return request, nil
}

func ValidStrength(v *float64) bool { return v == nil || *v >= 0 && *v <= 1 }
