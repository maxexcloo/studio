package media

import (
	"bytes"
	"encoding/binary"
	"io"
)

// StripPNGText gives a PNG without its text and EXIF chunks, where tools write the prompt and
// settings, and whether it dropped any. It reads the kept byte ranges of file in place, so the
// picture isn't encoded again; any other file comes back as it is.
func StripPNGText(file interface {
	io.ReadSeeker
	io.ReaderAt
}) (io.ReadSeeker, bool) {
	size, err := file.Seek(0, io.SeekEnd)
	if _, back := file.Seek(0, io.SeekStart); err != nil || back != nil {
		return file, false
	}
	var header [8]byte
	if _, err := file.ReadAt(header[:], 0); err != nil || !bytes.Equal(header[:], pngSignature) {
		return file, false
	}
	kept := &pngRanges{file: file}
	start, offset := int64(0), int64(len(pngSignature))
	for offset+12 <= size {
		if _, err := file.ReadAt(header[:], offset); err != nil {
			break
		}
		next := offset + 12 + int64(binary.BigEndian.Uint32(header[:4]))
		if next > size {
			break
		}
		kind := string(header[4:])
		if kind == "tEXt" || kind == "zTXt" || kind == "iTXt" || kind == "eXIf" {
			kept.keep(start, offset)
			start = next
		}
		offset = next
		if kind == "IEND" {
			break
		}
	}
	if start == 0 {
		return file, false
	}
	kept.keep(start, size)
	return kept, true
}

// pngRanges reads byte ranges of a file as one file.
type pngRanges struct {
	file   io.ReaderAt
	ranges [][2]int64
	size   int64
	at     int64
}

func (p *pngRanges) keep(start, end int64) {
	if end > start {
		p.ranges = append(p.ranges, [2]int64{start, end})
		p.size += end - start
	}
}

func (p *pngRanges) Read(b []byte) (int, error) {
	at := p.at
	for _, r := range p.ranges {
		if length := r[1] - r[0]; at >= length {
			at -= length
			continue
		}
		n, err := p.file.ReadAt(b[:min(int64(len(b)), r[1]-r[0]-at)], r[0]+at)
		p.at += int64(n)
		if n > 0 {
			err = nil
		}
		return n, err
	}
	return 0, io.EOF
}

func (p *pngRanges) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += p.at
	case io.SeekEnd:
		offset += p.size
	}
	if offset < 0 {
		return 0, io.ErrUnexpectedEOF
	}
	p.at = offset
	return offset, nil
}
