package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

// called is what a tool answers, as Chat and MCP read it.
func called(t *testing.T, s *Service, a accounts.Account, name, arguments string) (string, error) {
	t.Helper()
	made, err := s.tools()[name].Call(t.Context(), a, json.RawMessage(arguments))
	if err != nil {
		return "", err
	}
	out, err := json.Marshal(made)
	if err != nil {
		t.Fatal(err)
	}
	return string(out), nil
}

// Chat and MCP have a prompt varied as the composer does: as many versions as asked for, of what they
// name, by a writer told of the model and the LoRAs it runs with.
func TestAToolWritesVariationsOfAPrompt(t *testing.T) {
	t.Parallel()
	s, a, _, asked := openStudio(t)
	a.Access.Features["loras"] = true
	const model = `"model":"cloud/talker","prompt":"A sailor on a pier"`
	made, err := called(t, s, a, "rewrite_prompt", `{`+model+`,"generation_model":"`+radiancefake.ImageModel+`","variations":3,"vary":"the weather"}`)
	if err != nil {
		t.Fatal(err)
	}
	var draft Draft
	if err := json.Unmarshal([]byte(made), &draft); err != nil || len(draft.Variations) != 3 {
		t.Fatalf("three versions were asked for: %s, %v", made, err)
	}
	last := (*asked)[len(*asked)-1]
	told(t, "variations", (*asked)[0][0].Content+(*asked)[0][1].Content+last[0].Content+last[1].Content, []string{"the weather", houseGuide}, nil)

	before := len(*asked)
	for name, arguments := range map[string]string{
		"one version":              `"generation_model":"` + radiancefake.ImageModel + `","variations":1`,
		"too many":                 `"generation_model":"` + radiancefake.ImageModel + `","variations":9`,
		"no model to write for":    `"variations":3`,
		"what differs, but in one": `"generation_model":"` + radiancefake.ImageModel + `","vary":"the weather"`,
		"LoRAs of no model":        `"loras":["netting"]`,
	} {
		if made, err := called(t, s, a, "rewrite_prompt", `{`+model+`,`+arguments+`}`); err == nil {
			t.Errorf("%s: wrote %s", name, made)
		}
	}
	if len(*asked) != before {
		t.Error("a call that was refused asked a writer")
	}
}

// An upload's prompt is written once and kept, as Recreate keeps it; what has a prompt goes to reuse.
func TestAToolRecreatesWhatHasNoPrompt(t *testing.T) {
	t.Parallel()
	s, a, item, _ := openStudio(t)
	asked := 0
	s.Assistant.CloudChat = func(context.Context, string, []radiance.ChatMessage) (string, error) {
		asked++
		return `{"prompt":"A sailor mends a net on a pier, low angle"}`, nil
	}
	arguments := fmt.Sprintf(`{"id":%d,"generation_model":%q}`, item.ID, radiancefake.ImageModel)
	if made, err := called(t, s, a, "recreate_prompt", arguments); err == nil || !strings.Contains(err.Error(), "reuse") {
		t.Fatalf("an image with a prompt: %s, %v", made, err)
	}
	upload := items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "u"}
	if _, err := s.Store.Items.IngestMedia(t.Context(), "upload", &upload); err != nil {
		t.Fatal(err)
	}
	// It was described before, so no model has to see it.
	if err := s.Store.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO chat_recreations VALUES (?,?,?,?)", upload.ID, "another", "A sailor mends a net", `{}`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	arguments = fmt.Sprintf(`{"id":%d,"generation_model":%q}`, upload.ID, radiancefake.ImageModel)
	made, err := called(t, s, a, "recreate_prompt", arguments)
	if err != nil || !strings.Contains(made, "A sailor mends a net on a pier, low angle") {
		t.Fatalf("recreated as %s, %v", made, err)
	}
	if again, err := called(t, s, a, "recreate_prompt", arguments); err != nil || again != made || asked != 1 {
		t.Errorf("asked again: %s, %v, by %d calls", again, err, asked)
	}
	a.Access.Features["promptAssistant"] = false
	if made, err := called(t, s, a, "recreate_prompt", arguments); err == nil {
		t.Errorf("an account without the prompt assistant got %s", made)
	}
}

// A character's name and appearance come back for the caller to save, and nothing is saved.
func TestAToolWritesACharacter(t *testing.T) {
	t.Parallel()
	s, a, _, _ := openStudio(t, `{"name":"Tom","appearance":"a retired sailor with a silver beard"}`)
	made, err := called(t, s, a, "write_character", `{"model":"cloud/talker","words":"an old sailor"}`)
	if err != nil || made != `{"name":"Tom","appearance":"a retired sailor with a silver beard"}` {
		t.Fatalf("wrote %s, %v", made, err)
	}
	if have, err := s.Store.Characters.All(t.Context(), a.ID); err != nil || len(have) != 0 {
		t.Errorf("saved %+v, %v", have, err)
	}
}
