package collections

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestAudioModelValidationAndLoraConflict(t *testing.T) {
	t.Parallel()
	db := librarytest.Store(t)
	validAudio := records.Entry{Kind: "models", ID: "tts-1", Name: "TTS", Data: json.RawMessage(`{"kind":"audio","defaults":{"seconds":10,"voice":"nova","instructions":"calm","seed":42}}`)}
	if err := valid(&validAudio); err != nil {
		t.Fatalf("valid audio model rejected: %v", err)
	}
	upscaled := records.Entry{Kind: "models", ID: "clip", Name: "Clip", Data: json.RawMessage(`{"kind":"video","defaults":{"latent_upscale":2,"upscale_refine_steps":3}}`)}
	if err := valid(&upscaled); err != nil {
		t.Fatalf("a video model's latent upscale rejected: %v", err)
	}
	for _, bad := range []string{
		`{"kind":"audio","defaults":{"size":"1024x1024"}}`,
		`{"kind":"audio","defaults":{"sampler":"euler"}}`,
		`{"kind":"audio","defaults":{"output_format":"png"}}`,
		`{"kind":"image","defaults":{"voice":"nova"}}`,
		`{"kind":"chat","defaults":{"seed":1}}`,
	} {
		e := records.Entry{Kind: "models", ID: "m", Name: "M", Data: json.RawMessage(bad)}
		if err := valid(&e); err == nil {
			t.Errorf("invalid model defaults accepted: %s", bad)
		}
	}
	admin := accounts.Account{Role: accounts.Administrator, Access: accounts.Access{AllModels: true, Features: map[string]bool{"loras": true}}}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(409)
		w.Write([]byte(`{"error":{"message":"internal conflict detail: parked slot 3"}}`))
	}))
	defer upstream.Close()
	c := core.New(plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")})
	l := loras.New(c, nil)
	for _, call := range []struct {
		url     string
		handler func(http.ResponseWriter, *http.Request, accounts.Account)
	}{
		{"/loras?model=m", plugin.Handle(l.List).Serve},
		{"/loras/info?model=m&id=a", plugin.Handle(l.Info).Serve},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", call.url, nil)
		call.handler(w, r, admin)
		if w.Code != 409 || strings.Contains(w.Body.String(), "parked slot 3") {
			t.Fatalf("%s: got %d %s", call.url, w.Code, w.Body.String())
		}
	}
}
