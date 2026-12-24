package httpapi_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A chat attaches PDFs and text files as uploads: a model that reads documents gets them as file
// parts; another gets text files inline and refuses a PDF.
func TestChatSendsFilesAsTheModelReadsThem(t *testing.T) {
	t.Parallel()
	for _, documents := range []bool{true, false} {
		fake := radiancefake.New()
		var mu sync.Mutex
		var last json.RawMessage
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			data, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(data))
			if r.URL.Path == "/v1/chat/completions" {
				var body struct{ Messages []json.RawMessage }
				_ = json.Unmarshal(data, &body)
				mu.Lock()
				if !slices.ContainsFunc(body.Messages, func(m json.RawMessage) bool { return bytes.Contains(m, []byte(`"User: `)) }) {
					last = body.Messages[len(body.Messages)-1]
				}
				mu.Unlock()
			}
			if r.URL.Path != "/v1/models" || !documents {
				fake.ServeHTTP(w, r)
				return
			}
			// The fake's chat model reads documents, as Radiance's card says.
			recorder := httptest.NewRecorder()
			fake.ServeHTTP(recorder, r)
			w.Header().Set("Content-Type", "application/json")
			w.Write(bytes.Replace(recorder.Body.Bytes(), []byte(`"chat":true,`), []byte(`"chat":true,"documents":true,`), 1))
		}))
		t.Cleanup(upstream.Close)
		f := libraryStudio(t, upstream.URL)
		ev := apitest.Stream(t, f, "")
		upload := func(name, body string, status int) int64 {
			return apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/chat/files?name="+name, body, nil, status)).ID
		}
		notes := upload("notes.txt", "Tide at six.", 201)
		paper := upload("paper.pdf", "%PDF-1.7 fixture", 201)
		apitest.Request(t, f, "POST", "/api/plugins/chat/files?name=x.bin", "\xff\xfe", nil, 400).Body.Close()
		base := "/api/plugins/chat/conversations"
		path := base + "/" + apitest.ReadJSON[struct{ ID string }](t, apitest.Request(t, f, "POST", base, `{"model":"fixture-chat"}`, nil, 201)).ID
		if !documents {
			apitest.Request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":"Read these","files":[%d,%d]}`, notes, paper), nil, 400).Body.Close()
			apitest.Request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":"Read this","files":[%d]}`, notes), nil, 202).Body.Close()
		} else {
			apitest.Request(t, f, "POST", path+"/messages", fmt.Sprintf(`{"content":"Read these","files":[%d,%d]}`, notes, paper), nil, 202).Body.Close()
		}
		for !strings.Contains(string(apitest.EventOf(t, ev, "chat.turn").Data), `"status":"idle"`) {
		}
		mu.Lock()
		sent := string(last)
		mu.Unlock()
		if documents && (!strings.Contains(sent, `"type":"file"`) || !strings.Contains(sent, `"filename":"paper.pdf"`) || strings.Contains(sent, "Tide at six")) {
			t.Fatalf("a documents model was sent %s", sent)
		}
		if !documents && (strings.Contains(sent, `"type":"file"`) || !strings.Contains(sent, `notes.txt:\n`+"```"+`\nTide at six.\n`+"```")) {
			t.Fatalf("a model without documents was sent %s", sent)
		}
		thread := apitest.ReadJSON[struct {
			Messages []struct {
				Files []struct {
					ID         int64
					Name, MIME string
					Size       int64
				}
			}
		}](t, apitest.Request(t, f, "GET", path, "", nil, 200))
		if files := thread.Messages[0].Files; len(files) == 0 || files[0].Name != "notes.txt" || files[0].MIME != "text/plain" || files[0].Size != 12 {
			t.Fatalf("the message carries %+v", files)
		}
		res := apitest.Request(t, f, "GET", fmt.Sprintf("/api/plugins/chat/files/%d", paper), "", nil, 200)
		data, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.Header.Get("Content-Type") != "application/pdf" || string(data) != "%PDF-1.7 fixture" {
			t.Fatalf("the PDF came back as %s %q", res.Header.Get("Content-Type"), data)
		}
	}
}
