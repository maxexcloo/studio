package radiance

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
)

// AudioCapabilities is what an audio model's card says a /v1/audio/speech request may carry.
type AudioCapabilities struct {
	Audio bool `json:"audio_generation"`
	// AudioKind is speech, or music, whose input is the lyrics and instructions the style.
	AudioKind string `json:"audio_kind"`
	// AudioMaxSeconds is the longest duration a request may ask for; without one the model ends
	// the audio itself.
	AudioMaxSeconds           float64 `json:"audio_max_seconds"`
	AudioInstructions         bool    `json:"audio_instructions"`
	AudioInstructionsRequired bool    `json:"audio_instructions_required"`
	// AudioVoice says a voice may name one of the model's own: AudioVoices lists them, or with
	// AudioVoiceFree it takes any name. AudioVoiceLibrary says Voices lists the library's.
	AudioVoice        bool     `json:"audio_voice"`
	AudioVoices       []string `json:"audio_voices"`
	AudioVoiceFree    bool     `json:"audio_voice_free"`
	AudioVoiceLibrary bool     `json:"audio_voice_library"`
	// AudioMaxReferences is how many clips a request may give for the model to clone a voice from,
	// each with its transcript.
	AudioMaxReferences int `json:"audio_max_references"`
}

// Speech makes a request's audio whole and returns its bytes. A long song takes minutes, so the
// call waits as long as ctx allows.
func (c *Client) Speech(ctx context.Context, request map[string]json.RawMessage) (io.ReadCloser, error) {
	payload, err := json.Marshal(request)
	if err != nil {
		return nil, err
	}
	return c.request(context.WithValue(ctx, patientKey{}, true), http.MethodPost, "/v1/audio/speech", payload)
}

// Voices lists the library's voices a model clones.
func (c *Client) Voices(ctx context.Context, model string) ([]string, error) {
	var out struct {
		Voices []string `json:"voices"`
	}
	err := c.json(ctx, http.MethodGet, "/v1/audio/voices?model="+url.QueryEscape(model), nil, &out)
	return out.Voices, err
}
