package assistant

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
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

// The page's own name for the model is refused, not taken and then ignored.
func TestMoreLikeThisTakesOneNameForItsModel(t *testing.T) {
	t.Parallel()
	_, err := (&Service{}).tools()["more_like_this"].Call(t.Context(), accounts.Account{ID: 1}, json.RawMessage(`{"id":1,"generationModel":"flux"}`))
	if err == nil || !strings.Contains(err.Error(), `Did you mean "generation_model"?`) {
		t.Fatalf("generationModel: %v", err)
	}
}
