package library

import (
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Library records the LoRAs put beside Radiance by hand as it starts, which may land while the list is read.
func TestALoraRecordedWhileTheListIsReadStaysInIt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := librarytest.Store(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if err := db.Write(ctx, func(tx *sql.Tx) error {
			_, err := records.Save(ctx, tx, records.Entry{Kind: "loras", ID: "ink", Name: "Ink", Data: json.RawMessage("{}")}, 0)
			return err
		}); err != nil {
			t.Error(err)
		}
		io.WriteString(w, `{"files":[{"directory":"loras","name":"ink.safetensors","metadata":{"studio":{"source":"https://civitai.com/models/42"}}}]}`)
	}))
	defer upstream.Close()
	c := core.New(plugin.Services{Agent: agent.NewClient(upstream.URL, ""), Enabled: func(string) bool { return false }, Radiance: radiance.New(upstream.URL, ""), Store: db})
	l := library{Service: c, loras: loras.New(c, nil)}
	page, err := l.list(ctx, accounts.Account{ID: 1, Access: accounts.Access{Features: map[string]bool{"loras": true}}}, listQuery{recordQuery: recordQuery{Collection: core.Collection{Kind: "loras"}}})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != "ink" || page.Items[0].Source == nil {
		t.Fatalf("got %+v %v, want ink with its source", page.Items, err)
	}
}
