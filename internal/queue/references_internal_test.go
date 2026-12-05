package queue

import (
	"errors"
	"testing"
)

func TestTextOnlyVideoRefusesAStartPicture(t *testing.T) {
	if _, err := referenceFields("video", []string{"start"}, 0, true); !errors.Is(err, ErrInvalidJob) {
		t.Fatalf("a model whose card says it makes video from text only took a start picture: %v", err)
	}
	if fields, err := referenceFields("video", []string{"start"}, 0, false); err != nil || fields[0] != "input_reference" {
		t.Fatalf("a model that starts from a picture, or whose card does not say, lost input_reference: %v %v", fields, err)
	}
	if fields, err := referenceFields("video", []string{"start"}, 2, true); err != nil || fields[0] != "first_frame" {
		t.Fatalf("a keyframe model lost its first frame: %v %v", fields, err)
	}
}
