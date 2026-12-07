package httpapi_test

import (
	"fmt"
	"io"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
)

func TestVideoDownloadsAsGIF(t *testing.T) {
	fakeFFmpeg(t)
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	f := studio(t, t.TempDir(), upstream.URL)
	item := madeImage(t, f, stream(t, f, ""))
	path := fmt.Sprintf("/api/media/%d/gif", item)
	request(t, f, "GET", path, "", nil, 422).Body.Close()

	exec(t, f, `UPDATE media SET kind = 'video', mime = 'video/mp4', params = '{"fileName":"gum tree.mp4"}' WHERE id = ?`, item)
	res := request(t, f, "GET", path, "", nil, 200)
	body, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil || res.Header.Get("Content-Type") != "image/gif" ||
		res.Header.Get("Content-Disposition") != `attachment; filename="gum tree.gif"` || string(body) != "fixture thumb" {
		t.Fatalf("GIF download: %v %v %q", res.Header, err, body)
	}
}
