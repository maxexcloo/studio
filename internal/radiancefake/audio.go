package radiancefake

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
)

const (
	// MusicModel sings lyrics in the style its required instructions give, like MiniMax Music 3.
	MusicModel = "fixture-music"
	// SpeechModel speaks in one of its own voices or a library voice, like Ming 3.0 TTS.
	SpeechModel = "fixture-speech"
	// PlainAudioModel's card predates audio_kind, as Radiance's did, so Studio doesn't offer it.
	PlainAudioModel = "fixture-audio-plain"
)

// Voices are SpeechModel's library voices, and BuiltInVoices its own.
var (
	Voices        = []string{"Harbour", "Lighthouse"}
	BuiltInVoices = []string{"Coral", "Wren"}
)

var audioCards = []card{
	{ID: MusicModel, Object: "model", State: "resident", Capabilities: map[string]any{"audio_generation": true, "audio_kind": "music", "audio_max_seconds": 360,
		"audio_instructions": true, "audio_instructions_required": true, "audio_voice": false, "audio_voices": []string{}, "audio_voice_free": false, "audio_voice_library": false, "audio_max_references": 0}, Metadata: map[string]any{"display_name": "Fixture Music3"}},
	{ID: SpeechModel, Object: "model", State: "resident", Capabilities: map[string]any{"audio_generation": true, "audio_kind": "speech", "audio_max_seconds": 41,
		"audio_instructions": true, "audio_instructions_required": false, "audio_voice": true, "audio_voices": BuiltInVoices, "audio_voice_free": false, "audio_voice_library": true, "audio_max_references": 2}},
	{ID: PlainAudioModel, Object: "model", State: "resident", Capabilities: map[string]any{"audio_generation": true}},
}

// speechFields are the fields Radiance's /v1/audio/speech reads; it refuses any other.
var speechFields = []string{"model", "input", "instructions", "voice", "language", "response_format", "speed", "stream", "stream_format",
	"seed", "max_new_tokens", "duration", "num_inference_steps", "guidance_scale", "user", "references", "split_granularity",
	"timestamp_granularities"}

// speech answers with a second of rising tone as a WAV, after Radiance's checks of the request.
func speech(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if !decode(w, r, &body) {
		return
	}
	for key := range body {
		if !slices.Contains(speechFields, key) {
			problem(w, http.StatusBadRequest, "unknown field "+key)
			return
		}
	}
	input, _ := body["input"].(string)
	instructions, _ := body["instructions"].(string)
	switch {
	case body["stream"] == true && body["stream_format"] == "audio":
		problem(w, http.StatusBadRequest, "stream: stream sends Server-Sent Events and stream_format audio sends the bytes themselves; give one")
	case strings.TrimSpace(input) == "":
		problem(w, http.StatusBadRequest, "input: the text is required")
	case body["model"] == MusicModel && strings.TrimSpace(instructions) == "":
		problem(w, http.StatusBadRequest, "instructions: this model needs a style")
	default:
		if why := referencesProblem(body); why != "" {
			problem(w, http.StatusBadRequest, why)
			return
		}
		w.Header().Set("Content-Type", "audio/wav")
		_, _ = w.Write(tone(8000))
	}
}

// referencesProblem is why Radiance 2.14 refuses a request's references (speech_load_refs): each is
// an object of a clip, as a data: URL or bare base64, and its transcript, both required, up to the
// card's audio_max_references.
func referencesProblem(body map[string]any) string {
	if body["references"] == nil {
		return ""
	}
	references, ok := body["references"].([]any)
	if !ok {
		return `references: expected an array of {"audio", "text"}`
	}
	most := 0
	if i := slices.IndexFunc(audioCards, func(c card) bool { return c.ID == body["model"] }); i >= 0 {
		most, _ = audioCards[i].Capabilities["audio_max_references"].(int)
	}
	switch {
	case len(references) > 0 && most == 0:
		return "references: this model takes no reference audio; its voice is described in the input"
	case len(references) > most:
		return fmt.Sprintf("references: at most %d references a request", most)
	}
	for i, entry := range references {
		at := fmt.Sprintf("references[%d]", i)
		reference, ok := entry.(map[string]any)
		if !ok {
			return at + `: expected an object {"audio", "text"}`
		}
		for key := range reference {
			if key != "audio" && key != "text" {
				return at + "." + key + ": a reference is its audio and its text"
			}
		}
		audio, ok := reference["audio"].(string)
		if !ok {
			return at + ".audio: the clip is required, as a data: URL or base64 of an audio file"
		}
		if text, _ := reference["text"].(string); strings.TrimSpace(text) == "" {
			return at + ".text: the clip's transcript is required, as a non-empty string"
		}
		if rest, isURL := strings.CutPrefix(audio, "data:"); isURL {
			meta, data, found := strings.Cut(rest, ",")
			switch {
			case !found:
				return at + ".audio: malformed data: URL"
			case !strings.Contains(meta, "base64"):
				return at + ".audio: data: URL must be base64 encoded"
			}
			audio = data
		}
		data, err := base64.StdEncoding.DecodeString(audio)
		switch {
		case err != nil:
			return at + ".audio: invalid base64"
		case len(data) == 0:
			return at + ".audio: the clip could not be used: empty"
		}
	}
	return ""
}

func voices(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("model") != SpeechModel {
		respond(w, http.StatusOK, map[string]any{"voices": []string{}, "builtin": []string{}})
		return
	}
	respond(w, http.StatusOK, map[string]any{"voices": Voices, "builtin": BuiltInVoices})
}

// tone is a second of 16-bit mono PCM at rate as a WAV file: a 440 Hz tone growing from quiet to
// loud, so its waveform has a shape.
func tone(rate uint32) []byte {
	var b bytes.Buffer
	size := rate * 2
	for _, v := range []any{[]byte("RIFF"), 36 + size, []byte("WAVEfmt "), uint32(16), uint16(1), uint16(1), rate, rate * 2, uint16(2), uint16(16), []byte("data"), size} {
		_ = binary.Write(&b, binary.LittleEndian, v)
	}
	for i := range rate {
		t := float64(i) / float64(rate)
		_ = binary.Write(&b, binary.LittleEndian, int16(30000*t*math.Sin(2*math.Pi*440*t)))
	}
	return b.Bytes()
}
