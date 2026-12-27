"""Has gallery-dl ask the server of a test (GRABBERX_TEST_SITE) in place of TikTok, without waiting between tries."""

import os

from gallery_dl.extractor import tiktok

SITE = "https://www.tiktok.com"
ask = tiktok.TiktokExtractor.request


def request(self, url, *args, **kwargs):
    if url.startswith(SITE):
        url = os.environ["GRABBERX_TEST_SITE"] + url[len(SITE):]
    return ask(self, url, *args, **kwargs)


tiktok.TiktokExtractor.request = request
tiktok.TiktokExtractor.sleep = lambda *_: None
