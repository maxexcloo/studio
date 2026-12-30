package shares_test

import (
	"database/sql"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/shares"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

func TestSharesListSignedLinksAndServeThePublicPage(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"shares": shares.Plugin{}},
		map[string]config.Plugin{"shares": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	// A PNG whose text chunk holds its prompt, as generation tools write it.
	png := "\x89PNG\r\n\x1a\n\x00\x00\x00\x1dtEXtparameters\x00a wattle in flower\x00\x00\x00\x00\x00\x00\x00\x06IDATpixels\x00\x00\x00\x00\x00\x00\x00\x00IEND\x00\x00\x00\x00"
	item, err := f.Files.Ingest(t.Context(), "shared", media.Input{Record: items.Media{AccountID: 1, Kind: "image", MIME: "image/png",
		Title: "<Artwork>", Notes: "Bottlebrush by the creek"}, Body: io.NopCloser(strings.NewReader(png))})
	if err != nil {
		t.Fatal(err)
	}
	itemPath := fmt.Sprintf("/api/plugins/shares/media/%d", item.ID)
	link := apitest.ReadJSON[struct{ ID, URL string }](t, apitest.Request(t, f, "POST", itemPath, "", nil, 201))
	// A link made before Studio signed links has no salt, so it is never shown again.
	if err := f.DB.Write(t.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(t.Context(), `INSERT INTO media_shares(id,token_hash,media_id,created_at,salt) VALUES ('unsigned',?,?,1,'')`,
			accounts.TokenHash("unsigned-token"), item.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	listed := apitest.ReadJSON[[]struct{ ID, URL string }](t, apitest.Request(t, f, "GET", itemPath, "", nil, 200))
	if len(listed) != 2 || listed[0] != link || !strings.HasPrefix(link.URL, f.URL+"/share/") || listed[1].URL != "" {
		t.Fatalf("share list does not repeat the signed link alone: %+v %+v", listed, link)
	}
	// Nor is one signed with another key, whose address wouldn't open.
	hash := accounts.TokenHash(link.URL[strings.LastIndex(link.URL, "/")+1:])
	apitest.Exec(t, f, "UPDATE media_shares SET token_hash='another key' WHERE id=?", link.ID)
	if listed := apitest.ReadJSON[[]struct{ URL string }](t, apitest.Request(t, f, "GET", itemPath, "", nil, 200)); listed[0].URL != "" {
		t.Fatalf("the list shows an address that doesn't open: %+v", listed)
	}
	apitest.Exec(t, f, "UPDATE media_shares SET token_hash=? WHERE id=?", hash, link.ID)
	public := f.Guest()
	apitest.Request(t, public, "GET", "/api/shares/unsigned-token/file", "", nil, 200).Body.Close()
	path := strings.TrimPrefix(link.URL, f.URL)
	response := apitest.Request(t, public, "GET", path, "", nil, 200)
	page, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if !strings.Contains(string(page), "&lt;Artwork&gt;") || strings.Contains(string(page), "Bottlebrush") || response.Header.Get("Cache-Control") != "no-store" {
		t.Fatal("unexpected public page")
	}
	sharePath := strings.Replace(path, "/share/", "/api/shares/", 1)
	// A link opens its page, file and thumbnail only; there is no metadata to read.
	apitest.Request(t, public, "GET", sharePath, "", nil, 404).Body.Close()
	apitest.Request(t, public, "GET", sharePath+"/file", "", map[string]string{"Range": "bytes=0-6"}, 206).Body.Close()
	// The shared file and the owner's clean copy leave the prompt out; the owner's download keeps it.
	filePath := fmt.Sprintf("/api/media/%d/file", item.ID)
	for path, kept := range map[string]bool{sharePath + "/file": false, filePath + "?size=clean": false, filePath: true} {
		client := f
		if path == sharePath+"/file" {
			client = public
		}
		response := apitest.Request(t, client, "GET", path, "", nil, 200)
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if strings.Contains(string(body), "wattle") != kept || !strings.HasSuffix(string(body), "IEND\x00\x00\x00\x00") {
			t.Fatalf("%s holds the prompt, want %v: %q", path, kept, body)
		}
	}
	apitest.Request(t, f, "DELETE", itemPath+"/"+link.ID, "", nil, 204).Body.Close()
	apitest.Request(t, public, "GET", sharePath+"/file", "", nil, 404).Body.Close()
}

func TestSharedAudioPlaysOnThePublicPage(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"shares": shares.Plugin{}},
		map[string]config.Plugin{"shares": {Enabled: true}})
	item, err := f.Files.Ingest(t.Context(), "shared", media.Input{Record: items.Media{AccountID: 1, Kind: "audio", MIME: "audio/mpeg",
		Width: 640, Height: 360, Title: "Creek"}, Body: io.NopCloser(strings.NewReader("fixture media"))})
	if err != nil {
		t.Fatal(err)
	}
	link := apitest.ReadJSON[struct{ URL string }](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/plugins/shares/media/%d", item.ID), "", nil, 201))
	response := apitest.Request(t, f.Guest(), "GET", strings.TrimPrefix(link.URL, f.URL), "", nil, 200)
	page, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if !strings.Contains(string(page), "<audio") || strings.Contains(string(page), "<img") {
		t.Fatalf("shared audio isn't playable: %s", page)
	}
}

func TestSharedVideoIsServedAsACopyInRanges(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"shares": shares.Plugin{}},
		map[string]config.Plugin{"shares": {Enabled: true}})
	for mime, want := range map[string]int{"video/mp4": 206, "video/unknown": 404} {
		item, err := f.Files.Ingest(t.Context(), mime, media.Input{Record: items.Media{AccountID: 1, Kind: "video", MIME: mime,
			Width: 16, Height: 16, Duration: 1}, Body: io.NopCloser(strings.NewReader("original of " + mime))})
		if err != nil {
			t.Fatal(err)
		}
		link := apitest.ReadJSON[struct{ URL string }](t, apitest.Request(t, f, "POST", fmt.Sprintf("/api/plugins/shares/media/%d", item.ID), "", nil, 201))
		path := strings.Replace(strings.TrimPrefix(link.URL, f.URL), "/share/", "/api/shares/", 1) + "/file"
		response := apitest.Request(t, f.Guest(), "GET", path, "", map[string]string{"Range": "bytes=0-6"}, want)
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		// The stand-in ffmpeg writes "fixture thumb".
		if want == 206 && string(body) != "fixture" || strings.Contains(string(body), "original") {
			t.Errorf("%s: served %q", mime, body)
		}
	}
}

func TestRevokeAllEndsEveryLinkOfTheAccountAlone(t *testing.T) {
	t.Parallel()
	f := apitest.PluginStudio(t, "http://radiance.invalid", map[string]plugin.Plugin{"shares": shares.Plugin{}},
		map[string]config.Plugin{"shares": {Enabled: true}})
	apitest.Exec(t, f, `INSERT INTO accounts(id,subject,name) VALUES (900,'other','Other')`)
	tables := []string{"media_shares", "shares_chats", "shares_runs"}
	// Each account shares two items, one since hidden, a chat and a run.
	share := func(account int64) {
		t.Helper()
		for i, item := range apitest.AddItems(t, f, []apitest.FixtureItem{{Kind: "image"}, {Kind: "image"}}) {
			id := fmt.Sprintf("%d-%d", account, i)
			apitest.Exec(t, f, `UPDATE media SET account_id=?,hidden=? WHERE id=?`, account, i, item)
			apitest.Exec(t, f, `INSERT INTO media_shares(id,token_hash,media_id,created_at,salt) VALUES (?,?,?,1,'')`, id, accounts.TokenHash(id), item)
		}
		id := fmt.Sprintf("%d", account)
		apitest.Exec(t, f, `INSERT INTO shares_chats(chat_id,account_id,id,token_hash,salt,title,messages,created_at) VALUES (?,?,?,?,'','Chat','[]',1)`,
			id, account, "chat-"+id, accounts.TokenHash("chat-"+id))
		apitest.Exec(t, f, `INSERT INTO shares_runs(token_hash,account_id,group_id,created_at) VALUES (?,?,1,1)`, accounts.TokenHash("run-"+id), account)
	}
	left := func() (counts []int) {
		t.Helper()
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			for _, table := range tables {
				var n int
				if err := tx.QueryRowContext(t.Context(), "SELECT count(*) FROM "+table).Scan(&n); err != nil {
					return err
				}
				counts = append(counts, n)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return counts
	}
	share(900)
	others := left()
	share(1)
	events := apitest.Stream(t, f, "")
	apitest.Request(t, f, "DELETE", "/api/plugins/shares/links", "", nil, 204).Body.Close()
	// One event tells of them all, however many there were.
	apitest.Until(t, events, func(ev apitest.Event) bool {
		if ev.Kind == "shares.revoked" || ev.Kind == "shares.chat.changed" || ev.Kind == "shares.run.changed" {
			t.Fatalf("Revoke All sent %s for a single link", ev.Kind)
		}
		return ev.Kind == "shares.revoked.all"
	})
	if got := left(); !slices.Equal(got, others) || !slices.Equal(got, []int{2, 1, 1}) {
		t.Fatalf("Revoke All left %v of %v, want another account's %v", got, tables, others)
	}
	// With nothing shared it still answers.
	apitest.Request(t, f, "DELETE", "/api/plugins/shares/links", "", nil, 204).Body.Close()
}
