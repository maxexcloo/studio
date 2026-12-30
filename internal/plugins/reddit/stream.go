package reddit

import (
	"context"
	"io"
	"regexp"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Redlib's MP4 of a Reddit video has no sound. The video plays whole from its HLS stream, whose
// playlists each name one complete MP4, played in byte ranges: one for the picture and one for the
// sound. Import rebuilds the video from those two.

var (
	streamFile    = regexp.MustCompile(`^[\w.-]+\.(?:m3u8|mp4)$`)
	streamVariant = regexp.MustCompile(`(?m)^#EXT-X-STREAM-INF:([^\r\n]+)\r?\n([^#\r\n]+)`)
	streamMedia   = regexp.MustCompile(`(?m)^#EXT-X-MEDIA:([^\r\n]+)`)
	streamMap     = regexp.MustCompile(`(?m)^#EXT-X-MAP:URI="([^"]+)"`)
	streamAttrPat = regexp.MustCompile(`(?:^|,)([A-Z-]+)=("[^"]*"|[^,]*)`)
)

// streamAttr is one attribute of a playlist tag, without its quotes.
func streamAttr(attributes, name string) string {
	for _, match := range streamAttrPat.FindAllStringSubmatch(attributes, -1) {
		if match[1] == name {
			return strings.Trim(match[2], `"`)
		}
	}
	return ""
}

// streamTracks names a master playlist's sharpest picture playlist and the sound playlist it plays
// with, empty for a silent video.
func streamTracks(master string) (picture, sound string, ok bool) {
	best, group := -1, ""
	for _, variant := range streamVariant.FindAllStringSubmatch(master, -1) {
		if rate, _ := strconv.Atoi(streamAttr(variant[1], "BANDWIDTH")); rate > best {
			best, picture, group = rate, strings.TrimSpace(variant[2]), streamAttr(variant[1], "AUDIO")
		}
	}
	if group != "" {
		for _, track := range streamMedia.FindAllStringSubmatch(master, -1) {
			if streamAttr(track[1], "GROUP-ID") == group {
				sound = streamAttr(track[1], "URI")
				break
			}
		}
	}
	return picture, sound, streamFile.MatchString(picture) && (group == "") == (sound == "") && (sound == "" || streamFile.MatchString(sound))
}

// trackFile is the one whole MP4 a track's playlist plays, unencrypted, from start to end.
func trackFile(playlist string) (string, bool) {
	source := streamMap.FindStringSubmatch(playlist)
	if source == nil || !streamFile.MatchString(source[1]) || !strings.Contains(playlist, "#EXT-X-ENDLIST") || strings.Contains(playlist, "#EXT-X-KEY:") {
		return "", false
	}
	for line := range strings.Lines(playlist) {
		if line = strings.TrimSpace(line); line != "" && !strings.HasPrefix(line, "#") && line != source[1] {
			return "", false
		}
	}
	return source[1], true
}

// openStream rebuilds a Reddit video from its HLS stream on Redlib.
func (s *service) openStream(ctx context.Context, a accounts.Account, id string, from provenance.Origin) (media.Input, error) {
	base := s.client.Base.String() + "/hls/" + id + "/"
	refused := media.ImportError{Status: 502, Message: "Reddit did not return supported media"}
	playlist := func(file string) (string, error) {
		body, err := s.client.Download(ctx, base+file, nil)
		if err != nil {
			return "", err
		}
		defer body.Close()
		text, err := io.ReadAll(io.LimitReader(body, 256<<10))
		return string(text), err
	}
	track := func(file string) (io.ReadCloser, error) {
		list, err := playlist(file)
		if err != nil {
			return nil, err
		}
		source, ok := trackFile(list)
		if !ok {
			return nil, refused
		}
		body, _, err := media.Fetch(ctx, s.files, base+source)
		return body, err
	}
	master, err := playlist("HLSPlaylist.m3u8")
	if err != nil {
		return media.Input{}, refused
	}
	picture, sound, ok := streamTracks(master)
	if !ok {
		return media.Input{}, refused
	}
	body, err := track(picture)
	if err != nil {
		return media.Input{}, refused
	}
	if sound != "" {
		video := body
		defer video.Close()
		audio, err := track(sound)
		if err != nil {
			return media.Input{}, refused
		}
		defer audio.Close()
		if body, err = s.Media.JoinAudio(ctx, video, audio); err != nil {
			return media.Input{}, err
		}
	}
	return upload(body, a, "video", from)
}
