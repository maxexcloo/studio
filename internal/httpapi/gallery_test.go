package httpapi_test

import (
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestGroupGrantsAndAdminIsolation(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"data":[{"id":"allowed"},{"id":"hidden"}]}`)
	}))
	defer upstream.Close()
	f := apitest.Studio(t, t.TempDir(), upstream.URL)
	group := apitest.ReadJSON[accounts.Group](t, apitest.Request(t, f, "POST", "/api/admin/groups", `{"name":"Selected","models":["allowed"],"features":{"loras":false}}`, nil, 201))
	apitest.Request(t, f, "PUT", "/api/admin/default-group", fmt.Sprintf(`{"groupId":%q}`, group.ID), nil, 204).Body.Close()
	user, err := f.DB.Accounts.SignIn(t.Context(), "fixture user", "A User", false)
	if err != nil || user.GroupID == nil || *user.GroupID != group.ID || user.Access.Features["loras"] {
		t.Fatalf("wrong effective grant: %+v %v", user, err)
	}
	if !user.AllowsModel("allowed") || user.AllowsModel("hidden") {
		t.Fatal("wrong model grant")
	}
	if err := f.DB.Accounts.SaveGroup(t.Context(), user.ID, group); err != accounts.ErrForbidden {
		t.Fatalf("ordinary user edited group: %v", err)
	}
	apitest.Request(t, f, "DELETE", "/api/admin/groups/"+group.ID, "", nil, 409).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/admin/accounts/1", "", nil, 409).Body.Close()
	// Single-user mode keeps accounts it creates under local, where no one signs in as them.
	created := apitest.ReadJSON[accounts.AdminAccount](t, apitest.Request(t, f, "POST", "/api/admin/accounts", `{"name":"Second","role":"administrator","subject":"second"}`, nil, 201))
	if created.Subject != "local second" {
		t.Fatalf("single-user account identity: %+v", created)
	}
	apitest.Request(t, f, "POST", "/api/admin/accounts", `{"name":"Third","role":"user"}`, nil, 400).Body.Close()
	// Nor do they hold back the first OIDC administrator should the database later move to OIDC.
	if boss, err := f.DB.Accounts.SignIn(t.Context(), "https://issuer.example boss", "Boss", true); err != nil || boss.Role != accounts.Administrator {
		t.Fatalf("bootstrap administrator: %+v %v", boss, err)
	}
	apitest.Request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", user.ID), `{"role":"owner"}`, nil, 400).Body.Close()
	if edited := apitest.ReadJSON[accounts.AdminAccount](t, apitest.Request(t, f, "PATCH", fmt.Sprintf("/api/admin/accounts/%d", user.ID), `{"disabled":true}`, nil, 200)); edited.Name != "A User" || edited.Role != accounts.User || edited.GroupID == nil || *edited.GroupID != group.ID {
		t.Fatalf("a partial edit changed other fields: %+v", edited)
	}
	if _, err := f.DB.Accounts.SignIn(t.Context(), "fixture user", "A User", false); err != sql.ErrNoRows {
		t.Fatalf("disabled account signed in: %v", err)
	}
}
