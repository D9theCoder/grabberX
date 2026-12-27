"""Has gallery-dl ask the server of a test (GRABBERX_TEST_SITE) in place of TikTok, without waiting between tries.

With GRABBERX_TEST_OTHER_LIST it lists posts in another way than grabberX's reader knows, as a later gallery-dl may.
"""

import os
import sys

from gallery_dl.extractor import tiktok

SITE = "https://www.tiktok.com"
ask = tiktok.TiktokExtractor.request


def request(self, url, *args, **kwargs):
    if url.startswith(SITE):
        url = os.environ["GRABBERX_TEST_SITE"] + url[len(SITE):]
        if "/item_list" in url:
            url += f"&process={os.getpid()}"
    return ask(self, url, *args, **kwargs)


read = tiktok.TiktokPaginationRequest._request_data


def another_way(self, *args):
    if sys._getframe(1).f_code.co_name == "_page":
        raise AttributeError("_request_data")
    return read(self, *args)


tiktok.TiktokExtractor.request = request
if os.environ.get("GRABBERX_TEST_OTHER_LIST"):
    tiktok.TiktokPaginationRequest._request_data = another_way
tiktok.TiktokExtractor.sleep = lambda *_: None
