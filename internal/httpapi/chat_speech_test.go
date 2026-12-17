package httpapi_test

import (
	"io"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A reply is read aloud through Radiance's speech model, and only a reply on a speech model.
func TestChatReadsRepliesAloud(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := libraryStudio(t, upstream.URL)
	ev := stream(t, f, "")
	base := "/api/plugins/chat/conversations"
	path := base + "/" + readJSON[struct{ ID string }](t, request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
	request(t, f, "POST", path+"/messages", `{"content":"Say hello"}`, nil, 202).Body.Close()
	for !strings.Contains(string(eventOf(t, ev, "chat.turn").data), `"status":"idle"`) {
	}
	thread := readJSON[struct {
		Messages []struct {
			ID   int64
			Role string
		}
	}](t, request(t, f, "GET", path, "", nil, 200)).Messages
	speech := func(id int64) string { return path + "/messages/" + strconv.FormatInt(id, 10) + "/speech" }
	res := request(t, f, "GET", speech(thread[len(thread)-1].ID)+"?model="+radiancefake.SpeechModel, "", nil, 200)
	audio, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.Header.Get("Content-Type") != "audio/wav" || !strings.HasPrefix(string(audio), "RIFF") {
		t.Fatalf("read aloud as %s, %d bytes", res.Header.Get("Content-Type"), len(audio))
	}
	request(t, f, "GET", speech(thread[0].ID), "", nil, 404).Body.Close()
	request(t, f, "GET", speech(thread[len(thread)-1].ID)+"?model=fixture-chat", "", nil, 400).Body.Close()
}
