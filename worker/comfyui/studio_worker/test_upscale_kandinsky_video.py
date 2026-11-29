import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from studio_worker import upscale_kandinsky_video as kandinsky


class KandinskyVideoTests(unittest.IsolatedAsyncioTestCase):
    async def test_rejects_overlong_clips_before_loading_the_model(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source.mp4"
            commands = []

            async def command(*args):
                commands.append(args)
                if args[0] == "ffprobe":
                    output = Path(args[args.index("-o") + 1])
                    output.write_text(
                        json.dumps(
                            {
                                "streams": [
                                    {"width": 768, "height": 512, "nb_frames": "362"}
                                ]
                            }
                        )
                    )

            with (
                patch.object(kandinsky, "installed", return_value=True),
                self.assertRaisesRegex(ValueError, "up to 15 seconds"),
            ):
                await kandinsky.restore(
                    source,
                    source.with_name("restored.mp4"),
                    source.with_name("model"),
                    {"preScale": 1},
                    command,
                )
            self.assertEqual([args[0] for args in commands], ["ffmpeg", "ffprobe"])
            preprocess = commands[0]
            self.assertEqual(preprocess[preprocess.index("-frames:v") + 1], "362")
