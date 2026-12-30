package answering

import (
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestBatchDeltas(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		events := make(chan string, 10)
		b := BatchDeltas(func(text string) { events <- text })
		for range 450 {
			b.Add("é")
		}
		if len(events) != 2 || <-events != strings.Repeat("é", 200) || <-events != strings.Repeat("é", 200) {
			t.Fatal("fast tokens did not coalesce by character count")
		}
		time.Sleep(deltaInterval)
		synctest.Wait()
		if len(events) != 1 || <-events != strings.Repeat("é", 50) {
			t.Fatal("timer did not flush the remaining tokens")
		}
		b.Add("finish")
		b.Close()
		if len(events) != 1 || <-events != "finish" {
			t.Fatal("close did not flush the final delta")
		}
	})
}
