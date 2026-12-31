package chattest

import (
	"context"
	"database/sql"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// New is what Chat's parts share, with one conversation, "c", on the cloud model "cloud/talker", which
// converse answers. publish hears every event Chat sends.
func New(t *testing.T, converse func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error),
	publish func(kind string, value any)) (*assistant.Service, accounts.Account) {
	t.Helper()
	ctx := t.Context()
	db := NewStore(t)
	a := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true}}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
			VALUES ('c',?,'Talk','cloud/talker','idle','','t',0)`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	listed := []radiance.Model{{ID: "cloud/talker"}}
	listed[0].Capabilities.Chat, listed[0].Capabilities.Tools = true, true
	return assistant.New(plugin.Services{Store: db, Context: ctx, Enabled: func(string) bool { return false }, Assistant: Assistant(),
		Publish: func(_ int64, kind string, value any) error { publish(kind, value); return nil },
		Cloud: &plugin.Cloud{
			Models:   func(context.Context) ([]radiance.Model, error) { return listed, nil },
			Converse: converse}}), a
}

func Assistant() *choosing.Assistant {
	return &choosing.Assistant{Model: "cloud/writer", CloudChat: func(context.Context, string, []radiance.ChatMessage) (string, error) {
		return `{"next":["Make it night","Animate it"]}`, nil
	}}
}

// Replying is what Chat's parts share where the text model gives each reply in turn, and the messages it was asked with.
func Replying(t *testing.T, replies ...string) (*assistant.Service, accounts.Account, *[][]radiance.ChatMessage) {
	asked := &[][]radiance.ChatMessage{}
	s, a := New(t, func(_ context.Context, _ string, messages []radiance.ChatMessage, _ []radiance.ChatTool, _ func(string)) (radiance.ChatMessage, error) {
		*asked = append(*asked, messages)
		return radiance.ChatMessage{Role: "assistant", Content: replies[len(*asked)-1]}, nil
	}, func(string, any) {})
	return s, a, asked
}
