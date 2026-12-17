# -*- coding: utf-8 -*-
"""
TDX 運輸資料流通服務的薄封裝：換 token、打 endpoint。不做任何商業邏輯。

TDX 一律要帶 key（不帶直接 401 Valid API Key Required，2026-12-17 實測），
金鑰放在 repo 的 Actions secrets：TDX_CLIENT_ID、TDX_CLIENT_SECRET。
不進版控、不進前端——前端只讀整理好的 timetable.json。

流程是 OAuth2 client credentials：先拿 client id/secret 換一張 access token，
之後每個請求帶 Authorization: Bearer <token>。一輪只打一兩次，token 不快取。
"""

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

AUTH_URL = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token"
API_BASE = "https://tdx.transportdata.tw/api/basic"
USER_AGENT = "dipo221.github.io tamsui-line (personal timetable page)"

TIMEOUT = 30
RETRIES = 3
RETRY_WAIT = 2.0


def _request(req):
    last = None
    for attempt in range(RETRIES):
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            # 4xx 是我們的錯（金鑰錯、語法錯），重試也不會好，直接把 TDX 的訊息丟出來
            if 400 <= err.code < 500 and err.code != 429:
                body = err.read().decode("utf-8", "replace")[:300]
                raise RuntimeError("TDX 回 %d：%s" % (err.code, body)) from None
            last = err
        except (urllib.error.URLError, ValueError, OSError) as err:
            last = err
        if attempt < RETRIES - 1:
            time.sleep(RETRY_WAIT * (attempt + 1))
    raise RuntimeError("TDX 打不通：%s（%s）" % (req.full_url, last))


def token():
    cid = os.environ.get("TDX_CLIENT_ID", "").strip()
    secret = os.environ.get("TDX_CLIENT_SECRET", "").strip()
    if not cid or not secret:
        raise RuntimeError("沒有 TDX_CLIENT_ID / TDX_CLIENT_SECRET 環境變數")
    body = urllib.parse.urlencode({
        "grant_type": "client_credentials",
        "client_id": cid,
        "client_secret": secret,
    }).encode("ascii")
    req = urllib.request.Request(AUTH_URL, data=body, headers={
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": USER_AGENT,
    })
    data = _request(req)
    if "access_token" not in data:
        raise RuntimeError("TDX 換 token 沒有回 access_token：%s" % list(data))
    return data["access_token"]


def get(path, access_token, **params):
    """
    打一個 basic API 回解析後的 JSON。參數名照 OData 的寫法，
    $filter 這種帶錢字號的用 filter=... 傳進來，這裡補上 $。
    """
    params.setdefault("format", "JSON")
    qs = "&".join(
        "$%s=%s" % (k, urllib.parse.quote(str(v), safe=""))
        for k, v in params.items()
    )
    req = urllib.request.Request(API_BASE + path + "?" + qs, headers={
        "Authorization": "Bearer " + access_token,
        "User-Agent": USER_AGENT,
    })
    return _request(req)
