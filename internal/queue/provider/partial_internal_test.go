package provider

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestDefaultPartialImages(t *testing.T) {
	t.Parallel()
	card := func(fixed, def int) radiance.Model {
		var m radiance.Model
		m.Capabilities.ImageFixedSteps = fixed
		m.Capabilities.ImageDefaultSteps = def
		return m
	}
	for _, tc := range []struct {
		name    string
		job     store.Job
		request map[string]json.RawMessage
		card    radiance.Model
		want    int
	}{
		{"dream background", store.Job{Origin: "dream"}, nil, card(0, 25), 0},
		{"composer default unknown steps", store.Job{Origin: provenance.OriginComposer}, nil, card(0, 0), 3},
		{"composer standard 25 steps", store.Job{Origin: provenance.OriginComposer}, nil, card(0, 25), 3},
		{"composer turbo 8 steps", store.Job{Origin: provenance.OriginComposer}, nil, card(0, 8), 1},
		{"composer lightning 4 steps", store.Job{Origin: provenance.OriginComposer}, nil, card(4, 0), 0},
		{"composer request_defaults 8 steps", store.Job{Origin: provenance.OriginComposer}, nil, func() radiance.Model {
			m := card(0, 25)
			m.RequestDefaults = map[string]json.RawMessage{"num_inference_steps": json.RawMessage("8")}
			return m
		}(), 1},
		{"composer request 8 steps override", store.Job{Origin: provenance.OriginComposer}, map[string]json.RawMessage{"num_inference_steps": json.RawMessage("8")}, card(0, 25), 1},
		{"chat turbo 8 steps", store.Job{Origin: "chat"}, nil, card(0, 8), 0},
		{"chat standard 25 steps", store.Job{Origin: "chat"}, nil, card(0, 25), 1},
		{"chat unknown steps", store.Job{Origin: "chat"}, nil, card(0, 0), 1},
	} {
		if got := defaultPartialImages(tc.job, tc.request, tc.card); got != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, got, tc.want)
		}
	}
}
