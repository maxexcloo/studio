package media

import (
	"bytes"
	"io"
	"testing"
)

func TestStripPNGTextDropsTextAndEXIFChunksInPlace(t *testing.T) {
	written := pngWith([2]string{"IHDR", "0123456789abc"}, [2]string{"tEXt", "parameters\x00a red fox"}, [2]string{"zTXt", "prompt\x00\x00x"},
		[2]string{"pHYs", "123456789"}, [2]string{"iTXt", "workflow\x00\x00\x00\x00\x00{}"}, [2]string{"eXIf", "II*\x00"})
	want := pngWith([2]string{"IHDR", "0123456789abc"}, [2]string{"pHYs", "123456789"})
	stripped, dropped := StripPNGText(bytes.NewReader(written))
	if got, _ := io.ReadAll(stripped); !dropped || !bytes.Equal(got, want) {
		t.Fatalf("stripped = %q, %v; want %q", got, dropped, want)
	}
	// A Range request seeks to the end for the size, then to where it starts.
	if size, _ := stripped.Seek(0, io.SeekEnd); size != int64(len(want)) {
		t.Fatalf("size = %d, want %d", size, len(want))
	}
	stripped.Seek(30, io.SeekStart)
	if got, _ := io.ReadAll(stripped); !bytes.Equal(got, want[30:]) {
		t.Fatalf("from 30 = %q, want %q", got, want[30:])
	}
	for name, file := range map[string][]byte{"a PNG without text": want, "a JPEG": []byte("\xff\xd8\xff tEXt not a png")} {
		reader := bytes.NewReader(file)
		if same, dropped := StripPNGText(reader); dropped || same != io.ReadSeeker(reader) {
			t.Errorf("%s did not come back as it is", name)
		}
	}
}
