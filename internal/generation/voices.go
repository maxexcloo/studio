package generation

import (
	"context"
	"database/sql"
	"errors"
	"slices"

	"github.com/maxexcloo/studio/internal/generation/startervoices"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/voices"
)

// Voice is the account's saved voice of a name.
func (s Service) Voice(ctx context.Context, a accounts.Account, name string) (voices.Voice, error) {
	v, err := s.Store.Voices.Named(ctx, a.ID, name)
	if errors.Is(err, sql.ErrNoRows) {
		err = invalid("no saved voice is named " + name + "; voices lists them, and saves a starter by its name")
	}
	return v, err
}

// speak gives a call the clips of the saved voices it names, before its own references, each with its words.
func (s Service) speak(ctx context.Context, a accounts.Account, args *Request) error {
	if len(args.Voices) == 0 {
		return nil
	}
	if args.Kind != "audio" {
		return invalid("voices are for audio; leave them out of " + args.Kind)
	}
	if len(args.Transcripts) > len(args.References) {
		return invalid("give transcripts only for audio references, at most one for each")
	}
	var clips []int64
	var said []string
	for _, name := range args.Voices {
		v, err := s.Voice(ctx, a, name)
		if err != nil {
			return err
		}
		clips, said = append(clips, v.Media), append(said, v.Transcript)
	}
	args.References, args.Transcripts, args.Voices = slices.Concat(clips, args.References), slices.Concat(said, args.Transcripts), nil
	return nil
}

// StarterVoices are the starters the account hasn't saved, by name.
func StarterVoices(saved []voices.Voice) []string {
	left := []string{}
	for _, starter := range startervoices.All {
		if !slices.ContainsFunc(saved, func(v voices.Voice) bool { return starter.Named(v.Name) }) {
			left = append(left, starter.Name)
		}
	}
	return left
}

// AddStarterVoice puts a starter's clip in the account's gallery, once, and saves it as a voice, which the caller tells its other devices of.
func (s Service) AddStarterVoice(ctx context.Context, a accounts.Account, name string) (voices.Voice, error) {
	starter, ok := startervoices.Find(name)
	if !ok {
		return voices.Voice{}, invalid("no starter voice is named " + name)
	}
	body, from := starter.Open()
	input, err := media.Upload(body, a.ID, starter.Name+".mp3", from)
	if err != nil {
		return voices.Voice{}, err
	}
	input.Record.Title = starter.Name
	clip, err := s.Media.Ingest(ctx, "", input)
	if err != nil {
		return voices.Voice{}, err
	}
	return s.Store.Voices.Save(ctx, a.ID, voices.Voice{Name: starter.Name, Media: clip.ID, Transcript: startervoices.Transcript})
}
