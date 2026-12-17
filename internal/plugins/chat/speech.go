package chat

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// speech reads a reply aloud through Radiance's speech model, streaming its audio as it is made:
// on the model and voice the query names, else the first speech model at its own voice.
func (s *service) speech(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	id, ok := plugin.PathID(w, r, "messageId", "message")
	if !ok {
		return
	}
	var text string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT m.content FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
			WHERE m.id=? AND c.id=? AND c.account_id=? AND m.role='assistant'`, id, r.PathValue("id"), a.ID).Scan(&text)
	})
	if !respond(w, err) {
		return
	}
	if text = radiance.WithoutThinking(text); text == "" {
		respond(w, errInput)
		return
	}
	models, err := s.Radiance.Catalogue(ctx, s.Store, a)
	if !respond(w, err) {
		return
	}
	at := slices.IndexFunc(models, func(m radiance.Model) bool {
		c := m.Capabilities.AudioCapabilities
		return c.Audio && c.AudioKind == "speech" && (r.URL.Query().Get("model") == "" || m.ID == r.URL.Query().Get("model"))
	})
	if at < 0 {
		respond(w, errModel)
		return
	}
	model := models[at]
	// MP3 plays as it streams in every browser; WAV where the model makes no MP3.
	format, mime := "wav", "audio/wav"
	if slices.Contains(model.Capabilities.AudioResponseFormats, "mp3") {
		format, mime = "mp3", "audio/mpeg"
	}
	request := map[string]any{"model": model.ID, "input": text, "response_format": format, "stream": true, "stream_format": "audio"}
	if voice := r.URL.Query().Get("voice"); voice != "" {
		request["voice"] = voice
	}
	raw := map[string]json.RawMessage{}
	for key, value := range request {
		raw[key], _ = json.Marshal(value)
	}
	audio, err := s.Radiance.Speech(ctx, raw)
	var refused *radiance.HTTPError
	if errors.As(err, &refused) {
		plugin.Problem(w, refused.Status, refused.Message)
		return
	}
	if !respond(w, err) {
		return
	}
	defer audio.Close()
	w.Header().Set("Content-Type", mime)
	_, _ = io.Copy(flushing{w}, audio)
}

// flushing sends each piece of audio on as it arrives.
type flushing struct{ http.ResponseWriter }

func (f flushing) Write(p []byte) (int, error) {
	n, err := f.ResponseWriter.Write(p)
	http.NewResponseController(f.ResponseWriter).Flush()
	return n, err
}
