package radiance

import (
	"encoding/json"
	"testing"
)

func TestSpeechRecognitionIsNotChat(t *testing.T) {
	t.Parallel()
	var models []Model
	if err := json.Unmarshal([]byte(`[
		{"id":"asr","state":"resident","capabilities":{"chat":true,"audio":true,"documents":false,"tools":false}},
		{"id":"hears","state":"resident","capabilities":{"chat":true,"audio":true,"tools":true}},
		{"id":"plain","state":"resident","capabilities":{"chat":true}}
	]`), &models); err != nil {
		t.Fatal(err)
	}
	for i, want := range []bool{false, true, true} {
		if models[i].Capabilities.Chat != want {
			t.Errorf("%s: chat = %v, want %v", models[i].ID, !want, want)
		}
	}
	if got, _ := ResidentChat(models, "asr"); got != "hears" {
		t.Errorf("ResidentChat = %q, want hears", got)
	}

	// A card that says only its kind takes the capabilities it last listed.
	cold := Model{ID: "asr", Card: json.RawMessage(`{"id":"asr","capabilities":{"chat":true}}`)}
	cold.Capabilities.Chat = true
	if !cold.Recall(json.RawMessage(`{"chat":true,"audio":true,"tools":false}`)) || cold.Capabilities.Chat {
		t.Error("a recalled speech recognition model is offered as chat")
	}
}
