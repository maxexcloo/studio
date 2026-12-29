package assistant

import (
	"encoding/json"
	"testing"
)

// Chat holds an area's edit until the person has seen the place, and no other edit.
func TestChatAsksBeforeItEditsAnArea(t *testing.T) {
	t.Parallel()
	edit := (&Service{}).tools()["edit"]
	if !edit.Asks(json.RawMessage(`{"id":1,"change":"Redraw the hand.","area":{"left":1,"top":1,"right":9,"bottom":9}}`)) || edit.Asks(json.RawMessage(`{"id":1,"change":"Make it night"}`)) {
		t.Fatal("only an area's edit waits for the person")
	}
	var schema struct{ Properties map[string]json.RawMessage }
	if err := json.Unmarshal(edit.InputSchema, &schema); err != nil || schema.Properties["area"] == nil {
		t.Fatalf("edit's schema: %v", err)
	}
}
