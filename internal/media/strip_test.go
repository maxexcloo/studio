package media

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"io"
	"strings"
	"testing"
)

func TestStripMetadataDropsTextAndEXIFChunksInPlace(t *testing.T) {
	t.Parallel()
	written := pngWith([2]string{"IHDR", "0123456789abc"}, [2]string{"tEXt", "parameters\x00a red fox"}, [2]string{"zTXt", "prompt\x00\x00x"},
		[2]string{"pHYs", "123456789"}, [2]string{"iTXt", "workflow\x00\x00\x00\x00\x00{}"}, [2]string{"eXIf", "II*\x00"})
	want := pngWith([2]string{"IHDR", "0123456789abc"}, [2]string{"pHYs", "123456789"})
	stripped, dropped := StripMetadata(bytes.NewReader(written))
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
		if same, dropped := StripMetadata(reader); dropped || same != io.ReadSeeker(reader) {
			t.Errorf("%s did not come back as it is", name)
		}
	}
}

func TestStripMetadataKeepsAJPEGUprightAndItsPictureAsEncoded(t *testing.T) {
	t.Parallel()
	var picture bytes.Buffer
	if err := jpeg.Encode(&picture, image.NewGray(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	segment := func(marker byte, data string) string {
		return string([]byte{0xff, marker}) + string(binary.BigEndian.AppendUint16(nil, uint16(len(data)+2))) + data
	}
	// Little-endian EXIF with a camera's make before its orientation.
	exif := func(turn byte) string {
		return segment(0xe1, "Exif\x00\x00II*\x00\x08\x00\x00\x00\x02\x00"+
			"\x0f\x01\x02\x00\x06\x00\x00\x00\x26\x00\x00\x00"+"\x12\x01\x03\x00\x01\x00\x00\x00"+string([]byte{turn})+"\x00\x00\x00"+
			"\x00\x00\x00\x00"+"Camera")
	}
	encoded := picture.String()
	for name, turn := range map[string]byte{"upright": 1, "turned": 6} {
		written := encoded[:2] + segment(0xfe, "a red fox") + exif(turn) + segment(0xe1, "http://ns.adobe.com/xap/1.0/\x00<x/>") +
			segment(0xed, "Photoshop 3.0\x00caption") + encoded[2:]
		want := encoded
		if turn != 1 {
			want = encoded[:2] + segment(0xe1, "Exif\x00\x00MM\x00*\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00"+string([]byte{turn})+"\x00\x00\x00\x00\x00\x00") + encoded[2:]
		}
		stripped, dropped := StripMetadata(strings.NewReader(written))
		got, _ := io.ReadAll(stripped)
		if !dropped || string(got) != want {
			t.Fatalf("%s: stripped = %q, %v; want %q", name, got, dropped, want)
		}
		if _, err := jpeg.Decode(bytes.NewReader(got)); err != nil {
			t.Fatalf("%s: the stripped JPEG no longer decodes: %v", name, err)
		}
		stripped.Seek(-20, io.SeekEnd)
		if tail, _ := io.ReadAll(stripped); string(tail) != want[len(want)-20:] {
			t.Fatalf("%s: the last 20 bytes = %q", name, tail)
		}
	}
	if same, dropped := StripMetadata(strings.NewReader(encoded)); dropped || same == nil {
		t.Fatal("a JPEG without metadata did not come back as it is")
	}
}

func TestStripMetadataDropsWebPEXIFAndXMPAndSaysSoInItsHeader(t *testing.T) {
	t.Parallel()
	chunk := func(kind, data string) string {
		return kind + string(binary.LittleEndian.AppendUint32(nil, uint32(len(data)))) + data + strings.Repeat("\x00", len(data)%2)
	}
	webp := func(flags byte, chunks ...string) string {
		body := "WEBP" + chunk("VP8X", string([]byte{flags, 0, 0, 0, 7, 0, 0, 7, 0, 0})) + strings.Join(chunks, "")
		return "RIFF" + string(binary.LittleEndian.AppendUint32(nil, uint32(len(body)))) + body
	}
	// Flags: 0x10 alpha, 0x08 EXIF, 0x04 XMP.
	written := webp(0x1c, chunk("VP8L", "pixels!"), chunk("EXIF", "II*\x00camera"), chunk("XMP ", "<a red fox/>"))
	want := webp(0x10, chunk("VP8L", "pixels!"))
	stripped, dropped := StripMetadata(strings.NewReader(written))
	if got, _ := io.ReadAll(stripped); !dropped || string(got) != want {
		t.Fatalf("stripped = %q, %v; want %q", got, dropped, want)
	}
	stripped.Seek(20, io.SeekStart)
	if got, _ := io.ReadAll(stripped); string(got) != want[20:] {
		t.Fatalf("from 20 = %q, want %q", got, want[20:])
	}
	if _, dropped := StripMetadata(strings.NewReader(want)); dropped {
		t.Fatal("a WebP without metadata was changed")
	}
}

func TestStripMetadataDropsGIFCommentsAndWhatFollowsItsEnd(t *testing.T) {
	t.Parallel()
	head := "GIF89a\x01\x00\x01\x00\x80\x00\x00" + "\x00\x00\x00\xff\xff\xff" + "\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00"
	frame := "\x21\xf9\x04\x00\x0a\x00\x00\x00" + "\x2c\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02\x44\x01\x00"
	comment, xmp := "\x21\xfe\x09a red fox\x00", "\x21\xff\x0bXMP DataXMP\x05<fox>\x00"
	for name, test := range map[string][2]string{
		"comment and XMP": {head + comment + frame + xmp + ";", head + frame + ";"},
		"trailing bytes":  {head + frame + ";a red fox", head + frame + ";"},
		"not GIF blocks":  {head + frame + "a red fox", head + frame},
		"cut short":       {head + frame + "\x21\xfe\x20a red fox", head + frame},
	} {
		stripped, dropped := StripMetadata(strings.NewReader(test[0]))
		if got, _ := io.ReadAll(stripped); !dropped || string(got) != test[1] {
			t.Errorf("%s: stripped = %q, %v; want %q", name, got, dropped, test[1])
		}
	}
	if _, dropped := StripMetadata(strings.NewReader(head + frame + ";")); dropped {
		t.Error("a GIF without metadata was changed")
	}
}
