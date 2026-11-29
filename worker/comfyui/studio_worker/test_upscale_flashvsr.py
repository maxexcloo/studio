import unittest

from studio_worker.upscale_flashvsr import _framing


class FlashVSRFramingTests(unittest.TestCase):
    def test_model_padding_preserves_source_framing(self):
        wide = {"width": 1920, "height": 1080, "sample_aspect_ratio": "1:1"}
        rotated = {**wide, "side_data_list": [{"rotation": -90}]}
        anamorphic = {"width": 720, "height": 576, "sample_aspect_ratio": "64:45"}

        settings = {"target": 2048, "resolution": 1280, "maxResolution": 2304}
        self.assertEqual(_framing(wide, settings), (2048, 1152, 2048, 1152, 0, 0))
        self.assertEqual(_framing(rotated, settings), (1152, 2048, 1152, 2048, 0, 0))
        self.assertEqual(_framing(anamorphic, settings), (2048, 1152, 2048, 1152, 0, 0))

        settings["target"] = 0
        width, height, padded_width, padded_height, left, top = _framing(wide, settings)
        self.assertEqual((width, height), (2276, 1280))
        self.assertEqual((padded_width, padded_height), (2304, 1280))
        self.assertEqual((left, top), (14, 0))
