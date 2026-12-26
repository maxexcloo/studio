// TEMPORARY: removed once every tool calls its action directly.
package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"

	"github.com/maxexcloo/studio/internal/store"
)

// Invoke runs one of a plugin's own route handlers in process for a tool, so a tool action and its
// route share one implementation. A refusal becomes a ToolError with the route's message.
func Invoke(ctx context.Context, handler func(http.ResponseWriter, *http.Request, store.Account), a store.Account,
	method, path string, values map[string]string, body any) (any, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return nil, err
		}
	}
	r := httptest.NewRequestWithContext(ctx, method, path, bytes.NewReader(payload))
	for key, value := range values {
		r.SetPathValue(key, value)
	}
	w := httptest.NewRecorder()
	handler(w, r, a)
	if w.Code >= 400 {
		var problem struct{ Error string }
		if json.Unmarshal(w.Body.Bytes(), &problem) == nil && problem.Error != "" && w.Code < 500 {
			return nil, ToolError{Message: problem.Error}
		}
		return nil, fmt.Errorf("%s %s failed with status %d", method, path, w.Code)
	}
	if w.Body.Len() == 0 {
		return map[string]bool{"ok": true}, nil
	}
	var value any
	decoder := json.NewDecoder(w.Body)
	decoder.UseNumber()
	return value, decoder.Decode(&value)
}

// InvokeAs calls one of a plugin's handlers as the screens do and reads its answer as T.
func InvokeAs[T any](ctx context.Context, handler func(http.ResponseWriter, *http.Request, store.Account), a store.Account,
	method, path string, values map[string]string, body any) (T, error) {
	var out T
	answer, err := Invoke(ctx, handler, a, method, path, values, body)
	if err != nil {
		return out, err
	}
	raw, err := json.Marshal(answer)
	if err != nil {
		return out, err
	}
	return out, json.Unmarshal(raw, &out)
}

func (s Services) Downloads(w http.ResponseWriter, a store.Account) bool {
	return Respond(w, s.MayManageFiles(a), "")
}

func DownloadFailed(w http.ResponseWriter, err error) { Respond(w, DownloadError(err), "") }
