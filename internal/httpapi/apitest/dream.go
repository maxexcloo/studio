package apitest

import (
	"strings"
	"testing"
)

// UseInDream gives each model a Library record that lets Dream use it, of video where its name says so.
func UseInDream(t *testing.T, f Fixture, models ...string) Fixture {
	t.Helper()
	for _, id := range models {
		kind := "image"
		if strings.Contains(id, "video") {
			kind = "video"
		}
		Exec(t, f, `INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version,reviewed_at)
			VALUES (0,'models',?1,?1,'',json_object('kind',?2,'dream',json('true')),0,1,1)`, id, kind)
	}
	return f
}
