package radiancefake_test

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// The refusals are Radiance 2.14's, from speech_load_refs in its core/server/audio_gen.cpp.
func TestSpeechReferencesFollowRadiance(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(radiancefake.New())
	defer server.Close()
	client := radiance.New(server.URL, "")
	const clip = `{"audio":"data:audio/wav;base64,AAAA","text":"hello"}`
	for _, c := range []struct{ model, references, refused string }{
		{radiancefake.SpeechModel, `null`, ""},
		{radiancefake.SpeechModel, `[]`, ""},
		{radiancefake.MusicModel, `[]`, ""},
		{radiancefake.SpeechModel, `[` + clip + `]`, ""},
		{radiancefake.SpeechModel, `[{"audio":"AAAA","text":"hello"},` + clip + `]`, ""},
		{radiancefake.SpeechModel, `[` + clip + `,` + clip + `,` + clip + `]`, "at most 2 references"},
		{radiancefake.MusicModel, `[` + clip + `]`, "takes no reference audio"},
		{radiancefake.SpeechModel, clip, "expected an array"},
		{radiancefake.SpeechModel, `["AAAA"]`, "expected an object"},
		{radiancefake.SpeechModel, `[{"audio":"AAAA","text":"hello","name":"x"}]`, "references[0].name"},
		{radiancefake.SpeechModel, `[{"text":"hello"}]`, "references[0].audio: the clip is required"},
		{radiancefake.SpeechModel, `[{"audio":"AAAA"}]`, "references[0].text: the clip's transcript is required"},
		{radiancefake.SpeechModel, `[{"audio":"AAAA","text":" "}]`, "references[0].text"},
		{radiancefake.SpeechModel, `[{"audio":"data:audio/wav,AAAA","text":"hello"}]`, "must be base64"},
		{radiancefake.SpeechModel, `[{"audio":"https://example.com/a.wav","text":"hello"}]`, "invalid base64"},
	} {
		body, err := client.Speech(t.Context(), map[string]json.RawMessage{"model": json.RawMessage(`"` + c.model + `"`),
			"input": json.RawMessage(`"x"`), "instructions": json.RawMessage(`"folk"`), "references": json.RawMessage(c.references)})
		if err == nil {
			_, _ = io.Copy(io.Discard, body)
			body.Close()
		}
		var refused *radiance.HTTPError
		switch {
		case c.refused == "" && err != nil:
			t.Errorf("%s %s: %v", c.model, c.references, err)
		case c.refused != "" && (!errors.As(err, &refused) || refused.Status != http.StatusBadRequest || !strings.Contains(err.Error(), c.refused)):
			t.Errorf("%s %s: got %v, want a refusal saying %q", c.model, c.references, err, c.refused)
		}
	}
}
