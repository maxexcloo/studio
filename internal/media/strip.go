package media

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"image/jpeg"
	"io"
	"os"
)

// StripMetadata gives a PNG, JPEG, WebP or GIF without the metadata tools and cameras write into it
// (the prompt and settings, comments, XMP and EXIF), and whether it dropped any. It reads the kept
// byte ranges of file in place, so the picture isn't encoded again; any other file comes back as
// it is.
func StripMetadata(file interface {
	io.ReadSeeker
	io.ReaderAt
}) (io.ReadSeeker, bool) {
	size, err := file.Seek(0, io.SeekEnd)
	if _, back := file.Seek(0, io.SeekStart); err != nil || back != nil {
		return file, false
	}
	var head [12]byte
	_, _ = file.ReadAt(head[:], 0)
	kept := &keptRanges{file: file}
	switch {
	case bytes.Equal(head[:8], pngSignature):
		kept.png(size)
	case head[0] == 0xff && head[1] == 0xd8:
		kept.jpeg(size)
	case string(head[:4]) == "RIFF" && string(head[8:]) == "WEBP":
		kept.webp(size, head[:])
	case string(head[:4]) == "GIF8":
		kept.gif(size)
	}
	if !kept.dropped {
		return file, false
	}
	kept.keep(kept.from, size)
	return kept, true
}

// keptRanges reads byte ranges of a file, and the few bytes written in their place, as one file.
type keptRanges struct {
	file   io.ReaderAt
	pieces []piece
	size   int64
	at     int64
	// from is where the range being kept starts; dropped is whether anything was left out.
	from    int64
	dropped bool
}

// piece is a range of the file, or data in place of one.
type piece struct {
	start, end int64
	data       []byte
}

func (k *keptRanges) keep(start, end int64) {
	if end > start {
		k.pieces = append(k.pieces, piece{start: start, end: end})
		k.size += end - start
	}
}

// drop leaves the file's bytes from start to end out, with data in their place.
func (k *keptRanges) drop(start, end int64, data []byte) {
	k.keep(k.from, start)
	if len(data) > 0 {
		k.pieces = append(k.pieces, piece{end: int64(len(data)), data: data})
		k.size += int64(len(data))
	}
	k.from, k.dropped = end, true
}

// png drops a PNG's text and EXIF chunks.
func (k *keptRanges) png(size int64) {
	var header [8]byte
	offset := int64(len(pngSignature))
	for offset+12 <= size {
		if _, err := k.file.ReadAt(header[:], offset); err != nil {
			return
		}
		next := offset + 12 + int64(binary.BigEndian.Uint32(header[:4]))
		if next > size {
			return
		}
		kind := string(header[4:])
		if kind == "tEXt" || kind == "zTXt" || kind == "iTXt" || kind == "eXIf" {
			k.drop(offset, next, nil)
		}
		if offset = next; kind == "IEND" {
			return
		}
	}
}

// jpeg drops a JPEG's comments, XMP and Photoshop segments before its picture data, and its EXIF
// but for the orientation that keeps a turned picture upright.
func (k *keptRanges) jpeg(size int64) {
	// A segment's marker and length, then far enough to tell an APP1 segment's EXIF from its XMP.
	var header [4 + 21]byte
	offset := int64(2)
	for offset+4 <= size {
		n, _ := k.file.ReadAt(header[:], offset)
		marker := header[1]
		if n < 4 || header[0] != 0xff || marker == 0xda || marker == 0xd9 {
			return
		}
		next := offset + 2 + int64(binary.BigEndian.Uint16(header[2:4]))
		if next > size {
			return
		}
		name := header[4:n]
		switch {
		case marker == 0xfe || marker == 0xed || marker == 0xe1 && bytes.HasPrefix(name, []byte("http://ns.adobe.com/x")):
			k.drop(offset, next, nil)
		case marker == 0xe1 && bytes.HasPrefix(name, []byte("Exif\x00\x00")):
			exif := make([]byte, max(0, next-offset-10))
			_, _ = k.file.ReadAt(exif, offset+10)
			k.drop(offset, next, orientationSegment(exif))
		}
		offset = next
	}
}

// orientationSegment is a JPEG EXIF segment holding only the orientation tiff has, when that
// turns the picture.
func orientationSegment(tiff []byte) []byte {
	turn := orientation(tiff)
	if turn == 0 {
		return nil
	}
	// One directory with one entry: orientation, a short, counted once.
	return []byte{0xff, 0xe1, 0, 34, 'E', 'x', 'i', 'f', 0, 0, 'M', 'M', 0, 42, 0, 0, 0, 8,
		0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0}
}

// orientation is how EXIF says a picture turns to stand upright, from 2 to 8; 0 leaves it as it is.
// From 5 on, its width and height change places.
func orientation(tiff []byte) byte {
	if len(tiff) < 8 {
		return 0
	}
	var order binary.ByteOrder = binary.BigEndian
	if string(tiff[:2]) == "II" {
		order = binary.LittleEndian
	}
	directory := int64(order.Uint32(tiff[4:]))
	if directory+2 > int64(len(tiff)) {
		return 0
	}
	for entry, n := directory+2, int(order.Uint16(tiff[directory:])); n > 0 && entry+12 <= int64(len(tiff)); entry, n = entry+12, n-1 {
		if order.Uint16(tiff[entry:]) != 0x0112 {
			continue
		}
		if turn := order.Uint16(tiff[entry+8:]); turn >= 2 && turn <= 8 {
			return byte(turn)
		}
		return 0
	}
	return 0
}

// jpegSize is a JPEG's size as it is seen, upright.
func jpegSize(path string) (width, height int, err error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, 0, err
	}
	defer file.Close()
	size, err := jpeg.DecodeConfig(bufio.NewReader(file))
	if err != nil {
		return 0, 0, err
	}
	var header [10]byte
	for offset := int64(2); ; {
		if n, _ := file.ReadAt(header[:], offset); n < len(header) || header[0] != 0xff || header[1] == 0xda || header[1] == 0xd9 {
			return size.Width, size.Height, nil
		}
		length := int64(binary.BigEndian.Uint16(header[2:]))
		if header[1] == 0xe1 && string(header[4:]) == "Exif\x00\x00" {
			tiff := make([]byte, max(0, length-8))
			_, _ = file.ReadAt(tiff, offset+10)
			if orientation(tiff) >= 5 {
				return size.Height, size.Width, nil
			}
			return size.Width, size.Height, nil
		}
		offset += 2 + length
	}
}

// webp drops a WebP's EXIF and XMP chunks, and says so in its header and its size.
func (k *keptRanges) webp(size int64, head []byte) {
	var header [18]byte
	var flags int64
	removed := int64(0)
	for offset := int64(12); offset+8 <= size; {
		n, _ := k.file.ReadAt(header[:], offset)
		if n < 8 {
			break
		}
		length := int64(binary.LittleEndian.Uint32(header[4:8]))
		next := offset + 8 + length + length%2
		if next > size {
			break
		}
		switch string(header[:4]) {
		case "VP8X":
			if n == len(header) {
				flags = offset
			}
		case "EXIF", "XMP ":
			if removed == 0 {
				// The file's size, less what is dropped, is written once the chunks are counted.
				k.drop(0, 12, head)
				if flags > 0 {
					patched := make([]byte, len(header))
					_, _ = k.file.ReadAt(patched, flags)
					patched[8] &^= 0x08 | 0x04
					k.drop(flags, flags+int64(len(patched)), patched)
				}
			}
			k.drop(offset, next, nil)
			removed += next - offset
		}
		offset = next
	}
	if removed > 0 {
		binary.LittleEndian.PutUint32(head[4:8], uint32(int64(binary.LittleEndian.Uint32(head[4:8]))-removed))
	}
}

// gif drops a GIF's comments and the applications' extensions but the one that loops it, and
// anything past its end or that doesn't read as a GIF.
func (k *keptRanges) gif(size int64) {
	var window [32 << 10]byte
	var from, to int64
	at := func(offset int64) int64 {
		if offset < from || offset >= to {
			n, _ := k.file.ReadAt(window[:], offset)
			from, to = offset, offset+int64(n)
		}
		if offset >= to {
			return 0
		}
		return int64(window[offset-from])
	}
	// colours is the size of the colour table that packed says follows.
	colours := func(packed int64) int64 {
		if packed&0x80 == 0 {
			return 0
		}
		return 3 << (packed&7 + 1)
	}
	offset := 13 + colours(at(10))
	for offset < size {
		start, blocks, drop := offset, offset+2, false
		switch at(offset) {
		case 0x21:
			label := at(offset + 1)
			var name [12]byte
			_, _ = k.file.ReadAt(name[:], blocks)
			drop = label == 0xfe || label == 0xff && string(name[1:]) != "NETSCAPE2.0" && string(name[1:]) != "ANIMEXTS1.0"
		case 0x2c:
			blocks = offset + 11 + colours(at(offset+9))
		case 0x3b:
			if offset+1 < size {
				k.drop(offset+1, size, nil)
			}
			return
		default:
			k.drop(offset, size, nil)
			return
		}
		for offset = blocks; offset < size && at(offset) > 0; {
			offset += 1 + at(offset)
		}
		if offset++; offset > size {
			k.drop(start, size, nil)
			return
		}
		if drop {
			k.drop(start, offset, nil)
		}
	}
}

func (k *keptRanges) Read(b []byte) (int, error) {
	at := k.at
	for _, p := range k.pieces {
		length := p.end - p.start
		if at >= length {
			at -= length
			continue
		}
		b = b[:min(int64(len(b)), length-at)]
		if p.data != nil {
			k.at += int64(copy(b, p.data[at:]))
			return len(b), nil
		}
		n, err := k.file.ReadAt(b, p.start+at)
		k.at += int64(n)
		if n > 0 {
			err = nil
		}
		return n, err
	}
	return 0, io.EOF
}

func (k *keptRanges) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += k.at
	case io.SeekEnd:
		offset += k.size
	}
	if offset < 0 {
		return 0, io.ErrUnexpectedEOF
	}
	k.at = offset
	return offset, nil
}
