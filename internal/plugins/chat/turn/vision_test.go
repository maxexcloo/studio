package turn

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/chattest"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A cloud model reads images when the gateway says it does: Chat takes a picture with it and the
// writers send theirs; one that doesn't still refuses a picture in Chat.
func TestCloudModelsReadImagesAsTheGatewaySays(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := chattest.NewStore(t)
	a := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true}}}
	err := db.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "INSERT INTO accounts(subject,name,role) VALUES ('owner','Owner','administrator') RETURNING id").Scan(&a.ID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at)
			VALUES ('c',?,'Look','cloud/sighted','idle','','t',0)`, a.ID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	listed := []radiance.Model{{ID: "cloud/blind"}, {ID: "cloud/sighted"}}
	listed[1].Capabilities.ImageInput = true
	for i := range listed {
		listed[i].Capabilities.Chat = true
	}
	s := newService(assistant.New(plugin.Services{Store: db, Context: ctx, Enabled: func(string) bool { return false }, Assistant: chattest.Assistant(), Publish: func(int64, string, any) error { return nil },
		Cloud: &plugin.Cloud{
			Models: func(context.Context) ([]radiance.Model, error) { return listed, nil }}}))
	t.Cleanup(s.wait)

	for id, reads := range map[string]bool{"cloud/blind": false, "cloud/sighted": true} {
		m, err := s.Texts().Model(ctx, a, id)
		if err != nil || m.Capabilities.ImageInput != reads {
			t.Fatalf("%s reads images: %v, %v", id, m.Capabilities.ImageInput, err)
		}
	}
	picture := func(context.Context, *sql.Tx, wire.Conversation) (*int64, []wire.Message, error) {
		return nil, []wire.Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: "What is this?"}, Images: []int64{1}}}, nil
	}
	if _, err := s.begin(ctx, a, "c", "cloud/blind", nil, picture); !errors.Is(err, conversations.ErrBlind) {
		t.Fatalf("a model that can't read images took a picture: %v", err)
	}
	if _, err := s.begin(ctx, a, "c", "cloud/sighted", nil, picture); err != nil {
		t.Fatal(err)
	}
}

func TestCloudModelsHonourRestrictedModels(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := chattest.NewStore(t)
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO restricted_models(model) VALUES ('cloud/custom-raw')")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	listed := []radiance.Model{{ID: "cloud/safe"}, {ID: "cloud/suffix-uncensored"}, {ID: "cloud/custom-raw"}}
	for i := range listed {
		listed[i].Capabilities.Chat = true
	}
	s := newService(assistant.New(plugin.Services{
		Store: db,
		Cloud: &plugin.Cloud{Models: func(context.Context) ([]radiance.Model, error) { return listed, nil }},
	}))

	ordinary := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true}}}
	got, err := s.Texts().CloudModels(ctx, ordinary)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != "cloud/safe" {
		t.Fatalf("ordinary account cloudModels = %+v, want only cloud/safe", got)
	}
	if err := s.mayUse(ctx, ordinary, "cloud/custom-raw"); !errors.Is(err, choosing.ErrModel) {
		t.Fatalf("restricted cloud model without access returned %v, want errModel", err)
	}
	if err := s.mayUse(ctx, ordinary, "cloud/suffix-uncensored"); !errors.Is(err, choosing.ErrModel) {
		t.Fatalf("uncensored-suffixed cloud model without access returned %v, want errModel", err)
	}
	if err := s.mayUse(ctx, ordinary, "cloud/safe"); err != nil {
		t.Fatalf("unrestricted cloud model returned %v", err)
	}

	unrestricted := accounts.Account{Access: accounts.Access{Features: map[string]bool{"cloudModels": true, "uncensoredModels": true}}}
	got, err = s.Texts().CloudModels(ctx, unrestricted)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("unrestricted account cloudModels = %+v, want 3 models", got)
	}
	if err := s.mayUse(ctx, unrestricted, "cloud/custom-raw"); err != nil {
		t.Fatalf("restricted cloud model with access returned %v", err)
	}
}
