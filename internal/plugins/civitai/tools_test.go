package civitai

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestCivitaiInstallToolAllowsChatWithConfirmation(t *testing.T) {
	t.Parallel()
	s := &service{}
	tools := s.tools()
	install := tools["civitai_install"]
	if install.MCPOnly || !install.Admin || !install.Mutates || install.Asks == nil {
		t.Fatalf("civitai_install flags = %+v", install)
	}
	if !install.Asks(json.RawMessage(`{"action":"install","version":42}`)) {
		t.Fatal("civitai_install should ask for confirmation before installing")
	}
	if install.Asks(json.RawMessage(`{"action":"check_updates"}`)) {
		t.Fatal("civitai_install check_updates should run without confirmation")
	}
	look := tools["civitai_look"]
	if !look.ReturnsImages || look.MCPOnly || look.Mutates || look.Admin {
		t.Fatalf("civitai_look flags = %+v", look)
	}
	if !install.Allowed(accounts.Account{Role: accounts.Administrator}) || install.Allowed(accounts.Account{Role: accounts.User}) {
		t.Fatal("civitai_install should be administrator-only")
	}
}
