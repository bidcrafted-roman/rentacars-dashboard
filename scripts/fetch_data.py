"""
Сборщик данных для дашборда Rentacars.

Тянет ежедневную статистику Meta Ads и Google Ads через Windsor.ai API
и сделки из Битрикс24 (входящий вебхук), складывает всё в один JSON,
шифрует паролем (AES-256-GCM, ключ из PBKDF2-SHA256) и кладёт в docs/data/.

Переменные окружения:
  WINDSOR_API_KEY      ключ Windsor.ai
  BITRIX_WEBHOOK_URL   https://<портал>.bitrix24.kz/rest/<user>/<token>/
  DASHBOARD_PASSWORD   пароль для шифрования (без него данные не публикуются,
                       открытый data.json — только при ALLOW_PLAIN_DATA=true)
  PREV_DATA_URL        URL уже опубликованного файла данных (для инкрементального обновления)
  ADS_DAYS             сколько последних дней рекламы перезагружать (по умолчанию из config.json)
  FULL_REFRESH         "true" — перезагрузить всю историю с start_date
"""

import base64
import datetime as dt
import gzip
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

import requests
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "docs" / "data"
CONFIG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))

PBKDF2_ITER = 250_000
WINDSOR_URL = "https://connectors.windsor.ai/{connector}"
RATES_URLS = [
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@{date}/v1/currencies/{base}.min.json",
    "https://{date}.currency-api.pages.dev/v1/currencies/{base}.min.json",
]

WARNINGS = []  # некритичные проблемы — показываются в дашборде
session = requests.Session()
session.headers["User-Agent"] = "rentacars-dashboard/1.0"


def log(*args):
    print(*args, flush=True)


def env(name, default=""):
    # секреты, записанные из Windows PowerShell 5.1, могут начинаться с невидимого BOM
    return (os.environ.get(name) or default).strip().lstrip("﻿").strip()


def daterange(d_from, d_to):
    d = d_from
    while d <= d_to:
        yield d
        d += dt.timedelta(days=1)


def num(v):
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


# --------------------------------------------------------------------------- #
# Шифрование (совместимо с WebCrypto в docs/app.js)
# --------------------------------------------------------------------------- #

def derive_key(password: str, salt: bytes) -> bytes:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=PBKDF2_ITER)
    return kdf.derive(password.encode("utf-8"))


def encrypt(payload: dict, password: str) -> dict:
    raw = gzip.compress(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    salt, iv = os.urandom(16), os.urandom(12)
    ct = AESGCM(derive_key(password, salt)).encrypt(iv, raw, None)
    b64 = lambda b: base64.b64encode(b).decode("ascii")
    return {"v": 1, "kdf": "PBKDF2-SHA256", "iter": PBKDF2_ITER, "zip": "gzip",
            "salt": b64(salt), "iv": b64(iv), "ct": b64(ct)}


def decrypt(blob: dict, password: str) -> dict:
    d = lambda s: base64.b64decode(s)
    key = derive_key(password, d(blob["salt"]))
    raw = AESGCM(key).decrypt(d(blob["iv"]), d(blob["ct"]), None)
    return json.loads(gzip.decompress(raw).decode("utf-8"))


# --------------------------------------------------------------------------- #
# Предыдущие данные
# --------------------------------------------------------------------------- #

def load_previous(password: str) -> dict:
    """Берём уже опубликованные данные, чтобы не перезагружать всю историю каждый раз."""
    candidates = []
    url = env("PREV_DATA_URL")
    if url:
        candidates.append(("url", url))
    for name in ("data.enc.json", "data.json"):
        p = OUT_DIR / name
        if p.exists():
            candidates.append(("file", p))

    for kind, src in candidates:
        try:
            if kind == "url":
                r = session.get(src, timeout=60)
                if r.status_code != 200:
                    log(f"Предыдущие данные по {src}: HTTP {r.status_code}")
                    continue
                blob = r.json()
            else:
                blob = json.loads(src.read_text(encoding="utf-8"))
            if "ct" in blob:
                if not password:
                    continue
                data = decrypt(blob, password)
            else:
                data = blob
            log(f"Загружены предыдущие данные ({kind}): {len(data.get('ads', []))} строк рекламы, "
                f"{len(data.get('deals', []))} сделок")
            return data
        except Exception as e:  # повреждённый файл, сменился пароль и т.п.
            log(f"Не удалось прочитать предыдущие данные ({kind}): {e}")
    log("Предыдущих данных нет — будет полная загрузка")
    return {}


# --------------------------------------------------------------------------- #
# Курсы валют
# --------------------------------------------------------------------------- #

class Rates:
    """Курсы к базовой валюте по дням. rates[date][CUR] = сколько CUR за 1 единицу базовой."""

    def __init__(self, base: str, cache: dict):
        self.base = base.upper()
        self.cache = cache or {}

    def _fetch(self, date: str) -> dict:
        for tpl in RATES_URLS:
            url = tpl.format(date=date, base=self.base.lower())
            try:
                r = session.get(url, timeout=30)
                if r.status_code == 200:
                    j = r.json()
                    return {k.upper(): v for k, v in j[self.base.lower()].items()
                            if k.upper() in ("USD", "EUR", "KZT", "RUB", "UZS", "KGS", "GEL", "AED", "TRY", "INR")}
            except Exception:
                pass
        return {}

    def get(self, date: str, cur: str) -> float:
        cur = (cur or self.base).upper()
        if cur == self.base:
            return 1.0
        today = dt.date.today().isoformat()
        day = self.cache.get(date)
        if not day or cur not in day:
            fetched = self._fetch(date if date < today else "latest")
            if fetched:
                if date < today:  # курс текущего дня ещё может поменяться — не кешируем
                    self.cache[date] = fetched
                day = fetched
        if day and day.get(cur):
            return float(day[cur])
        # ближайший известный курс
        for d in sorted(self.cache, reverse=True):
            if self.cache[d].get(cur):
                return float(self.cache[d][cur])
        raise RuntimeError(f"Нет курса {cur}->{self.base} на {date}")

    def to_base(self, amount: float, date: str, cur: str) -> float:
        return amount / self.get(date, cur)


# --------------------------------------------------------------------------- #
# Реклама: Windsor.ai
# --------------------------------------------------------------------------- #

def windsor(connector: str, fields: list, account: str, d_from: dt.date, d_to: dt.date) -> list:
    params = {
        "api_key": env("WINDSOR_API_KEY"),
        "date_from": d_from.isoformat(),
        "date_to": d_to.isoformat(),
        "fields": ",".join(fields),
        "select_accounts": account,
    }
    for attempt in range(4):
        r = session.get(WINDSOR_URL.format(connector=connector), params=params, timeout=600)
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(10 * (attempt + 1))
            continue
        j = r.json()
        if isinstance(j, dict) and j.get("error"):
            raise RuntimeError(f"Windsor {connector}: {j['error']}")
        r.raise_for_status()
        return j.get("data", []) if isinstance(j, dict) else j
    raise RuntimeError(f"Windsor {connector}: сервис недоступен")


def fetch_ads(source: str, cfg: dict, d_from: dt.date, d_to: dt.date, rates: Rates) -> list:
    connector = {"meta": "facebook", "google": "google_ads"}[source]
    cur_field = {"meta": "account_currency", "google": "currency_code"}[source]
    clicks_field = cfg.get("clicks_field", "clicks")
    conv_fields = cfg.get("conversion_fields", {})
    adset_field = "adset_name" if source == "meta" else None  # у Meta город часто задан группой объявлений
    fields = sorted({"date", "account_id", "campaign", "spend", "impressions", "clicks",
                     clicks_field, cur_field, *conv_fields.keys(), *([adset_field] if adset_field else [])})

    rows = []
    # Windsor стабильнее отдаёт большие диапазоны кусками
    chunk = dt.timedelta(days=90)
    start = d_from
    while start <= d_to:
        end = min(start + chunk - dt.timedelta(days=1), d_to)
        log(f"  {source}: {start} … {end}")
        rows += windsor(connector, fields, cfg["account_id"], start, end)
        start = end + dt.timedelta(days=1)

    norm = lambda s: str(s or "").replace("act_", "").replace("-", "")
    want = norm(cfg["account_id"])
    out = {}
    for r in rows:
        acc = norm(r.get("account_id"))
        if acc and acc != want:
            continue
        date = str(r.get("date"))[:10]
        camp = r.get("campaign") or "(без названия)"
        adset = (r.get(adset_field) or "") if adset_field else ""
        cur = r.get(cur_field) or CONFIG["base_currency"]
        key = (date, camp, adset)
        row = out.setdefault(key, {"d": date, "s": source, "c": camp, "sp": 0.0, "im": 0, "cl": 0,
                                   "cv": 0.0, "x": {}})
        if adset_field:
            row["a"] = adset
        row["sp"] += rates.to_base(num(r.get("spend")), date, cur)
        row["im"] += int(num(r.get("impressions")))
        row["cl"] += int(num(r.get(clicks_field)))
        for f, label in conv_fields.items():
            v = num(r.get(f))
            row["cv"] += v
            row["x"][label] = row["x"].get(label, 0) + v

    result = []
    for row in out.values():
        if not (row["sp"] or row["im"] or row["cl"] or row["cv"]):
            continue
        row["sp"] = round(row["sp"], 4)
        row["cv"] = round(row["cv"], 2)
        row["x"] = {k: round(v, 2) for k, v in row["x"].items() if v}
        if not row["x"]:
            del row["x"]
        result.append(row)
    return result


# --------------------------------------------------------------------------- #
# Реклама: Meta Marketing API напрямую
# --------------------------------------------------------------------------- #

def graph_get(url: str, params: dict = None) -> dict:
    """GET к Graph API. Текст ошибок не содержит токен (он передаётся в параметрах запроса)."""
    for attempt in range(6):
        try:
            r = session.get(url, params=params, timeout=300)
        except requests.RequestException as e:
            if attempt < 5:
                time.sleep(5 * (attempt + 1))
                continue
            raise RuntimeError(f"Meta API недоступен ({type(e).__name__})") from None
        try:
            j = r.json()
        except ValueError:
            j = {}
        err = j.get("error") if isinstance(j, dict) else None
        if err:
            code = err.get("code")
            if code in (4, 17, 32, 613, 80000, 80004) or err.get("is_transient"):
                time.sleep(30 * (attempt + 1))  # лимиты запросов — ждём и повторяем
                continue
            raise RuntimeError(f"Meta API: {err.get('message')} (code {code}, subcode {err.get('error_subcode')})")
        if r.status_code >= 500:
            time.sleep(10 * (attempt + 1))
            continue
        if r.status_code != 200:
            raise RuntimeError(f"Meta API: HTTP {r.status_code}")
        return j
    raise RuntimeError("Meta API: превышен лимит запросов, попробуйте позже")


def fetch_meta_api(cfg: dict, d_from: dt.date, d_to: dt.date, rates: Rates) -> list:
    """Дневная статистика по группам объявлений из Meta Marketing API (insights, level=adset)."""
    token = env("META_ACCESS_TOKEN")
    ver = cfg.get("api_version", "v24.0")
    acc = str(cfg["account_id"]).replace("act_", "")
    url = f"https://graph.facebook.com/{ver}/act_{acc}/insights"
    link_clicks = cfg.get("clicks_field", "link_clicks") == "link_clicks"
    actions = cfg.get("conversion_actions") or {"lead": "Лиды"}

    rows = []
    start = d_from
    while start <= d_to:
        end = min(start + dt.timedelta(days=30), d_to)
        log(f"  meta (API): {start} … {end}")
        params = {
            "access_token": token,
            "level": "ad",
            "time_increment": 1,
            "time_range": json.dumps({"since": start.isoformat(), "until": end.isoformat()}),
            "fields": "date_start,campaign_name,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,"
                      "actions,account_currency",
            "use_unified_attribution_setting": "true",
            "limit": 500,
        }
        j = graph_get(url, params)
        while True:
            rows += j.get("data", [])
            nxt = (j.get("paging") or {}).get("next")
            if not nxt:
                break
            j = graph_get(nxt)
        start = end + dt.timedelta(days=1)

    out = []
    for r in rows:
        date = r.get("date_start")
        cur = r.get("account_currency") or CONFIG["base_currency"]
        acts = {a.get("action_type"): num(a.get("value")) for a in r.get("actions") or []}
        x = {label: acts.get(t, 0.0) for t, label in actions.items() if acts.get(t)}
        row = {
            "d": date, "s": "meta", "c": r.get("campaign_name") or "(без названия)",
            "a": r.get("adset_name") or "",
            "aid": str(r.get("ad_id") or ""),
            "ad": r.get("ad_name") or "",
            "sp": round(rates.to_base(num(r.get("spend")), date, cur), 4),
            "im": int(num(r.get("impressions"))),
            "cl": int(num(r.get("inline_link_clicks") if link_clicks else r.get("clicks"))),
            "cv": round(sum(x.values()), 2),
        }
        if x:
            row["x"] = {k: round(v, 2) for k, v in x.items()}
        if row["sp"] or row["im"] or row["cl"] or row["cv"]:
            out.append(row)
    return out


# --------------------------------------------------------------------------- #
# Реклама: Google Ads API напрямую (сервисный аккаунт)
# --------------------------------------------------------------------------- #

def google_access_token(scope: str = "https://www.googleapis.com/auth/adwords") -> str:
    from google.auth.transport.requests import Request
    from google.oauth2 import service_account
    try:
        info = json.loads(env("GOOGLE_ADS_SA_KEY"))
    except ValueError:
        raise RuntimeError("GOOGLE_ADS_SA_KEY — не JSON-ключ сервисного аккаунта") from None
    creds = service_account.Credentials.from_service_account_info(info, scopes=[scope])
    try:
        creds.refresh(Request())
    except Exception as e:
        raise RuntimeError(f"не удалось получить токен сервисного аккаунта ({type(e).__name__})") from None
    return creds.token


def ga4_access_token() -> str:
    """GA4: OAuth-доступ пользователя (секреты GA4_OAUTH_CLIENT + GA4_OAUTH_REFRESH_TOKEN, см. scripts/ga4_oauth_setup.ps1),
    без них — сервисный аккаунт из GOOGLE_ADS_SA_KEY."""
    refresh = env("GA4_OAUTH_REFRESH_TOKEN")
    if not refresh:
        return google_access_token("https://www.googleapis.com/auth/analytics.readonly")
    try:
        c = json.loads(env("GA4_OAUTH_CLIENT"))
        c = c.get("installed") or c.get("web") or c
        cid, secret = c["client_id"], c["client_secret"]
    except (ValueError, KeyError, TypeError, AttributeError):
        raise RuntimeError("GA4_OAUTH_CLIENT — не JSON OAuth-клиента Google") from None
    r = requests.post("https://oauth2.googleapis.com/token", timeout=30, data={
        "client_id": cid, "client_secret": secret, "refresh_token": refresh, "grant_type": "refresh_token"})
    if r.status_code != 200:
        try:
            err = r.json().get("error", "")
        except ValueError:
            err = ""
        raise RuntimeError(f"OAuth-токен GA4 не обновился: HTTP {r.status_code} {err}".strip())
    return r.json()["access_token"]


def fetch_google_api(cfg: dict, d_from: dt.date, d_to: dt.date, rates: Rates) -> list:
    """Дневная статистика кампаний из Google Ads API (GoogleAdsService.searchStream)."""
    ver = cfg.get("api_version", "v26")
    cid = str(cfg["account_id"]).replace("-", "")
    url = f"https://googleads.googleapis.com/{ver}/customers/{cid}/googleAds:searchStream"
    headers = {"Authorization": f"Bearer {google_access_token()}", "Content-Type": "application/json"}
    if cfg.get("login_customer_id"):
        headers["login-customer-id"] = str(cfg["login_customer_id"]).replace("-", "")
    if env("GOOGLE_ADS_DEVELOPER_TOKEN"):
        headers["developer-token"] = env("GOOGLE_ADS_DEVELOPER_TOKEN")
    label = next(iter((cfg.get("conversion_fields") or {"conversions": "Конверсии"}).values()))

    out = []
    start = d_from
    while start <= d_to:
        end = min(start + dt.timedelta(days=89), d_to)
        log(f"  google (API): {start} … {end}")
        query = ("SELECT segments.date, campaign.name, customer.currency_code, metrics.cost_micros, "
                 "metrics.impressions, metrics.clicks, metrics.conversions FROM campaign "
                 f"WHERE segments.date BETWEEN '{start.isoformat()}' AND '{end.isoformat()}'")
        for attempt in range(5):
            r = session.post(url, headers=headers, json={"query": query}, timeout=300)
            if r.status_code in (429, 500, 503) and attempt < 4:
                time.sleep(15 * (attempt + 1))
                continue
            break
        try:
            j = r.json()
        except ValueError:
            j = None
        if r.status_code != 200:
            err = (j[0] if isinstance(j, list) and j else j or {}).get("error", {}) if j else {}
            details = []
            for d in err.get("details", []) or []:
                for e in d.get("errors", []) or []:
                    code = ", ".join(f"{k}={v}" for k, v in (e.get("errorCode") or {}).items())
                    details.append(f"{code}: {e.get('message', '')}".strip(": "))
            raise RuntimeError(f"Google Ads API: HTTP {r.status_code} {err.get('status', '')} "
                               f"{'; '.join(details) or err.get('message', '')}".strip())
        for batch in j or []:
            for res in batch.get("results", []):
                date = res["segments"]["date"]
                cur = (res.get("customer") or {}).get("currencyCode") or CONFIG["base_currency"]
                m = res.get("metrics") or {}
                cv = round(num(m.get("conversions")), 2)
                row = {
                    "d": date, "s": "google", "c": (res.get("campaign") or {}).get("name") or "(без названия)",
                    "sp": round(rates.to_base(num(m.get("costMicros")) / 1e6, date, cur), 4),
                    "im": int(num(m.get("impressions"))),
                    "cl": int(num(m.get("clicks"))),
                    "cv": cv,
                }
                if cv:
                    row["x"] = {label: cv}
                if row["sp"] or row["im"] or row["cl"] or row["cv"]:
                    out.append(row)
        start = end + dt.timedelta(days=1)
    return out


# --------------------------------------------------------------------------- #
# Яндекс Директ: выгрузка «Мастер отчетов» из секрета YANDEX_DIRECT_ROWS
# --------------------------------------------------------------------------- #

def load_yandex_import(rates: Rates) -> tuple:
    """Строки рекламы Яндекс Директа из выгрузки: (строки, первый день, последний день)."""
    try:
        j = json.loads(env("YANDEX_DIRECT_ROWS"))
        rows_in = j["rows"]
    except (ValueError, KeyError, TypeError):
        raise RuntimeError("YANDEX_DIRECT_ROWS — не выгрузка Яндекс Директа (перезапустите scripts/yandex_import.ps1)") from None
    ycfg = CONFIG.get("yandex", {})
    cur = (j.get("currency") or ycfg.get("currency") or CONFIG["base_currency"]).upper()
    norm = lambda s: " ".join(str(s).lower().replace("ё", "е").split())
    goals = {norm(g): g for g in (ycfg.get("goals") or {}).values()}
    out, days = [], []
    for r in rows_in:
        d = str(r.get("d") or "")[:10]
        if not d:
            continue
        days.append(d)
        x = {}
        for k, v in (r.get("g") or {}).items():
            g = goals.get(norm(k))
            if g and num(v):
                x[g] = x.get(g, 0) + num(v)
        sp = num(r.get("sp"))
        row = {"d": d, "s": "yandex", "c": r.get("c") or "(без названия)",
               "sp": round(rates.to_base(sp, d, cur), 4) if sp else 0.0,
               "im": int(num(r.get("im"))), "cl": int(num(r.get("cl"))), "cv": round(sum(x.values()), 2)}
        if x:
            row["x"] = x
        if row["sp"] or row["im"] or row["cl"] or row["cv"]:
            out.append(row)
    d_from = str(j.get("from") or (min(days) if days else ""))[:10]
    d_to = str(j.get("to") or (max(days) if days else ""))[:10]
    return out, d_from, d_to


class YandexPending(RuntimeError):
    """Заявка на доступ к API Директа ещё не одобрена (ошибка 58) — это ожидание, а не сбой."""


def fetch_yandex_api(cfg: dict, d_from: dt.date, d_to: dt.date, rates: Rates) -> list:
    """Статистика кампаний по дням из Reports API Яндекс Директа (v5)."""
    goals = {str(k): v for k, v in (cfg.get("goals") or {}).items()}
    model = cfg.get("attribution_model") or "AUTO"
    params = {
        "SelectionCriteria": {"DateFrom": d_from.isoformat(), "DateTo": d_to.isoformat()},
        "FieldNames": ["Date", "CampaignName", "Impressions", "Clicks", "Cost"] + (["Conversions"] if goals else []),
        "ReportName": f"rentacars {d_from} {d_to} {int(time.time())}",
        "ReportType": "CAMPAIGN_PERFORMANCE_REPORT",
        "DateRangeType": "CUSTOM_DATE",
        "Format": "TSV",
        "IncludeVAT": "YES" if cfg.get("include_vat", True) else "NO",
    }
    if goals:
        params["Goals"] = list(goals)[:10]
        params["AttributionModels"] = [model]
    headers = {
        "Authorization": f"Bearer {env('YANDEX_DIRECT_TOKEN')}",
        "Accept-Language": "ru",
        "processingMode": "auto",
        "returnMoneyInMicros": "false",
        "skipReportHeader": "true",
        "skipReportSummary": "true",
    }
    if cfg.get("client_login"):
        headers["Client-Login"] = cfg["client_login"]
    deadline = time.time() + 15 * 60
    while True:
        r = session.post("https://api.direct.yandex.com/json/v5/reports", json={"params": params},
                         headers=headers, timeout=120)
        if r.status_code == 200:
            break
        if r.status_code in (201, 202) and time.time() < deadline:
            time.sleep(min(60, max(2, int(num(r.headers.get("retryIn")) or 5))))
            continue
        code = 0
        try:
            e = r.json().get("error", {})
            code = int(num(e.get("error_code")))
            msg = f"{e.get('error_string', '')} {e.get('error_detail', '')}".strip()
        except (ValueError, AttributeError):
            msg = r.text[:200]
        if code == 58:
            raise YandexPending(msg)
        if r.status_code in (201, 202):
            msg = "отчёт не успел сформироваться за 15 минут"
        raise RuntimeError(f"Reports API: HTTP {r.status_code} {msg}".strip())

    cur = (cfg.get("currency") or CONFIG["base_currency"]).upper()
    lines = r.content.decode("utf-8").splitlines()
    if not lines:
        return []
    head = lines[0].split("\t")
    idx = {h: i for i, h in enumerate(head)}
    conv_cols = [(i, h.split("_")[1]) for i, h in enumerate(head) if h.startswith("Conversions_")]
    out = []
    for line in lines[1:]:
        v = line.split("\t")
        if len(v) < len(head):
            continue
        val = lambda name: num(v[idx[name]].replace("--", "")) if name in idx else 0
        date = v[idx["Date"]]
        x = {}
        for i, gid in conv_cols:
            n = num(v[i].replace("--", ""))
            if n and gid in goals:
                x[goals[gid]] = x.get(goals[gid], 0) + n
        sp = val("Cost")
        row = {"d": date, "s": "yandex", "c": v[idx["CampaignName"]] or "(без названия)",
               "sp": round(rates.to_base(sp, date, cur), 4) if sp else 0.0,
               "im": int(val("Impressions")), "cl": int(val("Clicks")), "cv": round(sum(x.values()), 2)}
        if x:
            row["x"] = x
        if row["sp"] or row["im"] or row["cl"] or row["cv"]:
            out.append(row)
    return out


# --------------------------------------------------------------------------- #
# Google Analytics 4 (Data API)
# --------------------------------------------------------------------------- #

def ga4_report(pid: str, token: str, d_from: dt.date, d_to: dt.date, dims: list, metrics: list,
               events: list = None) -> list:
    """runReport с постраничной выгрузкой. Возвращает [[значения измерений..., значения метрик...], ...]."""
    url = f"https://analyticsdata.googleapis.com/v1beta/properties/{pid}:runReport"
    body = {
        "dateRanges": [{"startDate": d_from.isoformat(), "endDate": d_to.isoformat()}],
        "dimensions": [{"name": d} for d in dims],
        "metrics": [{"name": m} for m in metrics],
        "limit": 100000,
        "keepEmptyRows": False,
    }
    if events:
        body["dimensionFilter"] = {"filter": {"fieldName": "eventName", "inListFilter": {"values": events}}}
    out, offset = [], 0
    while True:
        body["offset"] = offset
        for attempt in range(5):
            r = session.post(url, json=body, headers={"Authorization": f"Bearer {token}"}, timeout=300)
            if r.status_code in (429, 500, 503) and attempt < 4:
                time.sleep(20 * (attempt + 1))
                continue
            break
        try:
            j = r.json()
        except ValueError:
            j = {}
        if r.status_code != 200:
            err = (j or {}).get("error", {})
            raise RuntimeError(f"GA4 Data API: HTTP {r.status_code} {err.get('status', '')} {err.get('message', '')}".strip())
        rows = j.get("rows", [])
        for row in rows:
            out.append([v.get("value", "") for v in row.get("dimensionValues", [])] +
                       [v.get("value", "0") for v in row.get("metricValues", [])])
        offset += len(rows)
        if not rows or offset >= int(j.get("rowCount", 0)):
            break
    return out


def short_path(url: str) -> str:
    """Путь страницы без параметров и домена, не длиннее 80 символов."""
    p = (url or "").split("?")[0].split("#")[0]
    p = re.sub(r"^https?://[^/]+", "", p)
    return p[:80] or "/"


def fetch_ga4(cfg: dict, prev: dict, full: bool, today: dt.date) -> tuple:
    """Ключевые события по минутам (вся история) и сессии по часам (последние hourly_days дней)."""
    pid = str(cfg["property_id"])
    token = ga4_access_token()
    start = dt.date.fromisoformat(cfg.get("start_date") or CONFIG["start_date"])
    refresh = int(cfg.get("refresh_days", 3))
    hourly_from = today - dt.timedelta(days=int(cfg.get("hourly_days", 120)))

    prev_ev, prev_hr = ([], []) if full else (prev.get("ga_ev", []), prev.get("ga_hr", []))
    ev_from = start if (full or not prev_ev or prev.get("ga_property") != pid) \
        else max(start, today - dt.timedelta(days=refresh))
    hr_from = hourly_from if (full or not prev_hr or prev.get("ga_property") != pid) \
        else max(hourly_from, today - dt.timedelta(days=refresh))

    # 1) ключевые события с точностью до минуты; код заявки передаётся в link_text события wa_lead
    log(f"ga4: события {ev_from} … {today}")
    ev_cut = ev_from.strftime("%Y%m%d")
    ga_ev = [e for e in prev_ev if e["m"][:8] < ev_cut]
    dims = ["dateHourMinute", "eventName", "sessionSource", "sessionMedium", "sessionCampaignName",
            "sessionManualAdContent", "landingPage", "linkText"]
    code_re = re.compile(cfg.get("lead_code_regex", r"RC-[A-Z0-9]{4,6}"))
    start_chunk = ev_from
    while start_chunk <= today:
        end_chunk = min(start_chunk + dt.timedelta(days=89), today)
        for v in ga4_report(pid, token, start_chunk, end_chunk, dims, ["eventCount"], cfg.get("key_events")):
            m, e, s, md, c, ac, lp, lt, n = v
            code = code_re.search(lt or "")
            row = {"m": m, "e": e, "s": s, "md": md, "c": c, "n": int(num(n))}
            if ac and ac not in ("(not set)", "(none)"):
                row["ac"] = ac[:60]
            if lp and lp not in ("(not set)",):
                row["lp"] = short_path(lp)
            if code:
                row["k"] = code.group(0)
            ga_ev.append(row)
        start_chunk = end_chunk + dt.timedelta(days=1)

    # 2) сессии по часам и источникам
    log(f"ga4: сессии {hr_from} … {today}")
    hr_cut = hr_from.strftime("%Y%m%d")
    old_cut = hourly_from.strftime("%Y%m%d")
    ga_hr = [h for h in prev_hr if old_cut <= h["h"][:8] < hr_cut]
    for v in ga4_report(pid, token, hr_from, today,
                        ["dateHour", "sessionSource", "sessionMedium", "sessionCampaignName"],
                        ["sessions", "engagedSessions"]):
        h, s, md, c, ss, es = v
        if int(num(ss)) or int(num(es)):
            ga_hr.append({"h": h, "s": s, "md": md, "c": c, "ss": int(num(ss)), "es": int(num(es))})

    ga_ev.sort(key=lambda e: e["m"])
    ga_hr.sort(key=lambda h: h["h"])
    return ga_ev, ga_hr


# --------------------------------------------------------------------------- #
# Битрикс24
# --------------------------------------------------------------------------- #

def bitrix_base() -> str:
    base = env("BITRIX_WEBHOOK_URL").strip().strip('"\'').rstrip("/")
    if base and not base.lower().startswith("http"):
        base = "https://" + base
    if "/rest/" not in base:
        raise RuntimeError("BITRIX_WEBHOOK_URL должен быть адресом вебхука вида https://<портал>/rest/<id>/<токен>/")
    return base


def bx(method: str, params: dict) -> dict:
    url = bitrix_base() + f"/{method}.json"
    for attempt in range(5):
        r = session.post(url, json=params, timeout=120)
        if r.status_code == 503 or (r.status_code == 400 and "QUERY_LIMIT_EXCEEDED" in r.text):
            time.sleep(2 * (attempt + 1))
            continue
        j = r.json()
        if "error" in j:
            raise RuntimeError(f"Bitrix {method}: {j.get('error')} {j.get('error_description', '')}")
        return j
    raise RuntimeError(f"Bitrix {method}: превышен лимит запросов")


def channel_rules_sig() -> str:
    rules = CONFIG["bitrix"].get("channel_rules", {})
    clean = {ch: {k: v for k, v in r.items() if not k.startswith("_")} for ch, r in rules.items()}
    return hashlib.sha1(json.dumps(clean, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]


def channel_of(deal: dict) -> str:
    utm = (deal.get("UTM_SOURCE") or "").lower()
    medium = (deal.get("UTM_MEDIUM") or "").lower()
    src = (deal.get("SOURCE_ID") or "").upper()
    for ch, rule in CONFIG["bitrix"].get("channel_rules", {}).items():
        if medium and medium in [m.lower() for m in rule.get("utm_medium_exclude", [])]:
            pass  # органика/переходы с того же сайта — не реклама
        elif utm and any(tok.lower() in utm for tok in rule.get("utm_source", [])):
            return ch
        if src and src in [s.upper() for s in rule.get("source_id", [])]:
            return ch
    return "other"


def resolve_revenue_field() -> str:
    """Код поля сделки, из которого берётся выручка. В config можно указать код (UF_CRM_…) или название поля."""
    want = str(CONFIG["bitrix"].get("revenue_field") or "OPPORTUNITY").strip()
    if want.upper() == "OPPORTUNITY" or want.upper().startswith("UF_"):
        return "OPPORTUNITY" if want.upper() == "OPPORTUNITY" else want
    norm = lambda s: " ".join(str(s or "").lower().replace("ё", "е").split())
    target = norm(want)
    try:
        fields = bx("crm.deal.fields", {}).get("result", {})
    except Exception as e:
        WARNINGS.append(f"bitrix: не удалось получить поля сделки ({e}) — выручка из «Сумма»")
        return "OPPORTUNITY"
    labels = {code: {norm(f.get(k)) for k in ("formLabel", "listLabel", "filterLabel", "title")} - {""}
              for code, f in fields.items()}
    found = [c for c, ls in labels.items() if target in ls] or \
            [c for c, ls in labels.items() if any(target in l for l in ls)]
    if not found:
        WARNINGS.append(f"bitrix: в сделках нет поля «{want}» — выручка из «Сумма»")
        return "OPPORTUNITY"
    code = found[0]
    log(f"  Битрикс24: выручка из поля «{want}» ({code}, тип {fields[code].get('type')})")
    return code


MESSAGE_KEYS = ("fm", "lc", "pc", "mc", "fb")


# --- успешные сделки: финальная успешная стадия + стадии из bitrix.success_stages ---

def _stage_key(name) -> str:
    return re.sub(r"\s+", "", str(name or "").lower().replace("ё", "е"))


def success_sig() -> str:
    names = sorted(_stage_key(s) for s in CONFIG["bitrix"].get("success_stages") or [])
    return hashlib.sha1(json.dumps(names, ensure_ascii=False).encode()).hexdigest()[:12] if names else ""


def stage_category(entity_id) -> int:
    """DEAL_STAGE → 0, DEAL_STAGE_5 → 5, не стадия сделки → -1."""
    m = re.fullmatch(r"DEAL_STAGE(?:_(\d+))?", str(entity_id or ""))
    return int(m.group(1) or 0) if m else -1


def success_stage_ids(stages: dict, cats: list, all_cats: dict) -> set:
    """ID промежуточных стадий из bitrix.success_stages (по названию) в выбранных воронках."""
    wanted = {_stage_key(s): s for s in CONFIG["bitrix"].get("success_stages") or []}
    ids, found = set(), {}
    for sid, s in stages.items():
        k = _stage_key(s.get("n"))
        if k in wanted and s.get("c", -1) >= 0 and (not cats or s["c"] in cats):
            ids.add(sid)
            found.setdefault(k, set()).add(s["c"])
    for k, name in wanted.items():
        got = found.get(k, set())
        if not got:
            log(f"  Битрикс24: стадия «{name}» не найдена ни в одной воронке")
            continue
        miss = [all_cats.get(str(c), str(c)) for c in cats if c not in got]
        log(f"  Битрикс24: успешной считается стадия «{name}» (воронок: {len(got)})"
            + (f"; её нет в воронках: {', '.join(miss)}" if miss else ""))
    return ids


def fetch_success_history(deals: dict, win_ids: set, since: str) -> int:
    """Первый переход сделок на стадии успеха из истории стадий Битрикс24 → deal["wp"] (дата)."""
    changed = 0
    for sid in sorted(win_ids):
        start = 0
        while True:
            j = bx("crm.stagehistory.list", {"entityTypeId": 2, "order": {"ID": "ASC"},
                                             "filter": {"STAGE_ID": sid, ">=CREATED_TIME": since},
                                             "select": ["OWNER_ID", "STAGE_ID", "CREATED_TIME"], "start": start})
            for it in (j.get("result") or {}).get("items", []) or []:
                d = deals.get(int(num(it.get("OWNER_ID"))))
                day = str(it.get("CREATED_TIME") or "")[:10]
                if d is not None and day and (not d.get("wp") or day < d["wp"]):
                    d["wp"] = day
                    changed += 1
            if not j.get("next"):
                break
            start = j["next"]
            time.sleep(0.3)
    return changed


def success_day(d: dict, win_ids: set):
    """Дата успеха сделки: первый переход на стадию успеха (история) или дата закрытия; None — не успешная."""
    if d.get("st") == "S":
        days = [d.get("wp"), d.get("dz")]
    elif d.get("st") == "P" and d.get("sg") in win_ids:
        days = [d.get("wp"), d.get("mv")]
    else:
        return None
    dc = d.get("dc") or ""
    days = [x for x in days if x and x >= dc]
    return min(days) if days else (d.get("dz") or dc or None)


def bx_batch(cmds: dict) -> dict:
    """Пакетный вызов REST Битрикс24 (до 50 команд). cmds: {ключ: (метод, параметры)}."""
    from urllib.parse import urlencode

    def flat(prefix, v, out):
        if isinstance(v, dict):
            for k, x in v.items():
                flat(f"{prefix}[{k}]" if prefix else k, x, out)
        elif isinstance(v, (list, tuple)):
            for i, x in enumerate(v):
                flat(f"{prefix}[{i}]", x, out)
        else:
            out.append((prefix, v))
        return out

    cmd = {k: f"{m}?{urlencode(flat('', p, []))}" for k, (m, p) in cmds.items()}
    j = bx("batch", {"halt": 0, "cmd": cmd})
    return (j.get("result") or {}).get("result") or {}


def first_message_text(comments: list) -> str:
    """Текст первых сообщений клиента из комментариев Wazzup в таймлайне сделки (до 3 сообщений)."""
    texts = []
    for c in sorted(comments or [], key=lambda c: c.get("CREATED") or ""):
        t = str(c.get("COMMENT") or "")
        t = re.sub(r"\[img\].*?\[/img\]", "", t, flags=re.S)
        t = re.sub(r"\[/?[a-zA-Z]+[^\]]*\]", "", t).replace("&nbsp;", " ")
        if "по обращению в" in t:  # сообщения клиента; ответы менеджеров начинаются с имени сотрудника
            texts.append(t.split(":", 1)[-1])
        if len(texts) >= 3:
            break
    return " ".join(texts)


def fetch_first_messages(deals: list, today: dt.date) -> None:
    """Для сделок из WhatsApp читает первые сообщения клиента и сохраняет только найденные коды:
    lc — код заявки сайта, pc — промокод сайта, mc — код объявления Meta, fb — ссылка fb.me (реклама Meta)."""
    acfg = CONFIG.get("attribution", {})
    days = int(acfg.get("message_days", 60))
    since = (today - dt.timedelta(days=days)).strftime("%Y%m%d")
    fixed = str(acfg.get("message_since") or "").replace("-", "")
    if fixed.isdigit() and len(fixed) == 8:
        since = min(since, fixed)  # разовое чтение более старых сделок; прочитанные коды сохраняются
    prefixes = tuple(acfg.get("message_source_prefixes", ["WZ", "9|WZ", "2|WZ"]))
    lead_re = re.compile(CONFIG.get("ga4", {}).get("lead_code_regex", r"RC-[A-Z0-9]{4,6}"))
    promo = {k.upper(): v for k, v in (acfg.get("promo_codes") or {}).items()}
    promo_re = re.compile(r"\b(" + "|".join(map(re.escape, promo)) + r")\b", re.I) if promo else None
    meta_re = re.compile(acfg.get("meta_ad_code_regex", r"\(M(\d{1,4})\)"))

    msg_cats = {int(c) for c in acfg.get("message_pipelines") or [] if str(c).strip().isdigit()}
    todo = [d for d in deals if not d.get("fm") and (d.get("tm") or "")[:8] >= since
            and (str(d.get("sid") or "").startswith(prefixes) or d.get("cat") in msg_cats)]
    if not todo:
        return
    log(f"  Битрикс24: первые сообщения WhatsApp — {len(todo)} сделок с {since[:4]}-{since[4:6]}-{since[6:]}")
    for i in range(0, len(todo), 50):
        part = todo[i:i + 50]
        res = bx_batch({str(d["id"]): ("crm.timeline.comment.list",
                                        {"filter": {"ENTITY_TYPE": "deal", "ENTITY_ID": d["id"]},
                                         "order": {"CREATED": "ASC"}}) for d in part})
        for d in part:
            comments = res.get(str(d["id"]))
            if comments is None:
                continue  # команда не выполнилась — попробуем в следующий раз
            text = first_message_text(comments)
            d["fm"] = 1
            m = lead_re.search(text.upper())
            if m:
                d["lc"] = m.group(0)
            if promo_re:
                m = promo_re.search(text)
                if m:
                    d["pc"] = m.group(1).upper()
            m = meta_re.search(text)
            if m:
                d["mc"] = "M" + m.group(1)
            if "fb.me/" in text:
                d["fb"] = 1
        time.sleep(0.5)


def local_minute(s: str) -> str:
    """'2026-12-10T14:32:05+05:00' → '202612101432' в часовом поясе отчётов GA4 (config ga4.utc_offset_hours)."""
    try:
        t = dt.datetime.fromisoformat(s)
        if t.tzinfo:
            off = float(CONFIG.get("ga4", {}).get("utc_offset_hours", 5))
            t = t.astimezone(dt.timezone(dt.timedelta(hours=off)))
        return t.strftime("%Y%m%d%H%M")
    except (ValueError, TypeError):
        return re.sub(r"\D", "", s or "")[:12]


def parse_money(value, default_cur: str) -> tuple:
    """'15000|KZT', '15 000,50', 15000 → (сумма, валюта)."""
    if isinstance(value, list):
        value = value[0] if value else None
    if value in (None, "", False):
        return 0.0, default_cur
    s, cur = str(value), default_cur
    if "|" in s:
        s, cur = s.split("|", 1)
        cur = (cur or default_cur).strip().upper()
    s = s.replace(" ", "").replace(" ", "").replace(",", ".")
    try:
        return float(s), cur
    except ValueError:
        m = re.search(r"-?\d+(?:\.\d+)?", s)
        return (float(m.group()) if m else 0.0), cur


def fetch_bitrix(prev: dict, rates: Rates, full: bool) -> tuple:
    rev_field = resolve_revenue_field()
    if not full and prev.get("deals") and prev.get("revenue_field") != rev_field:
        log(f"  Битрикс24: сменилось поле выручки ({prev.get('revenue_field') or 'OPPORTUNITY'} → {rev_field}) — перезагружаю все сделки")
        full = True
    if not full and prev.get("deals") and prev.get("channel_rules_sig") != channel_rules_sig():
        # канал сделки считается по UTM/источнику при загрузке — после смены правил пересчитываем все сделки
        log("  Битрикс24: изменились правила каналов (channel_rules) — перезагружаю все сделки")
        full = True
    prev_deals = {d["id"]: d for d in prev.get("deals", [])}
    deals = {} if full else dict(prev_deals)
    last_sync = None if full else prev.get("bitrix_synced_at")

    flt = {}
    if last_sync:
        since = (dt.datetime.fromisoformat(last_sync) - dt.timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%S")
        flt[">=DATE_MODIFY"] = since
        log(f"  Битрикс24: сделки, изменённые с {since}")
    else:
        flt[">=DATE_CREATE"] = CONFIG["start_date"]
        log(f"  Битрикс24: все сделки с {CONFIG['start_date']}")
    all_cats = fetch_categories(prev)
    cats = resolve_category_ids(all_cats)
    if cats:
        flt["@CATEGORY_ID"] = cats
    passes = [flt]
    # воронки, добавленные в config после прошлой загрузки: их сделки разово догружаются за всю историю
    known = set((prev.get("categories") or {}).keys())
    new_cats = [c for c in cats if last_sync and known and str(c) not in known]
    if new_cats:
        log(f"  Битрикс24: новые воронки {new_cats} — загружаю их сделки с {CONFIG['start_date']}")
        passes.append({">=DATE_CREATE": CONFIG["start_date"], "@CATEGORY_ID": new_cats})

    # стадии (названия, порядок, воронка) и стадии, которые считаются успехом
    stages, win_ids = {}, set()
    try:
        st = bx("crm.status.list", {"order": {"SORT": "ASC"}})
        for s in st.get("result", []):
            cat = stage_category(s.get("ENTITY_ID"))
            if cat >= 0:
                stages[s["STATUS_ID"]] = {"n": s.get("NAME"), "o": int(num(s.get("SORT"))), "c": cat}
        win_ids = success_stage_ids(stages, cats, all_cats)
        for sid in win_ids:
            stages[sid]["w"] = 1
    except Exception as e:
        log(f"  Битрикс24: не удалось получить стадии: {e}")
        stages = prev.get("stages", {})
        win_ids = {k for k, v in stages.items() if v.get("w")}
    sig = success_sig()
    sig_changed = prev.get("success_sig") != sig
    if win_ids and last_sync and sig_changed:
        # сделки, которые сейчас на стадиях успеха, перечитываются (нужна дата последнего перехода)
        log("  Битрикс24: изменились стадии успеха — перечитываю сделки на них")
        passes.append({">=DATE_CREATE": CONFIG["start_date"], "@STAGE_ID": sorted(win_ids)})

    select = ["ID", "DATE_CREATE", "CLOSEDATE", "CLOSED", "STAGE_ID", "STAGE_SEMANTIC_ID", "MOVED_TIME",
              "OPPORTUNITY", "CURRENCY_ID", "SOURCE_ID", "UTM_SOURCE", "UTM_MEDIUM", "UTM_CAMPAIGN", "CATEGORY_ID"]
    if rev_field not in select:
        select.append(rev_field)

    def add_deal(d: dict) -> int:
        deal_id = int(d["ID"])
        created = (d.get("DATE_CREATE") or "")[:10]
        closed = (d.get("CLOSEDATE") or "")[:10] if d.get("CLOSED") == "Y" else None
        sem = d.get("STAGE_SEMANTIC_ID") or "P"
        amount, cur = parse_money(d.get(rev_field), d.get("CURRENCY_ID") or CONFIG["base_currency"])
        day_for_rate = closed or created
        try:
            amount_base = rates.to_base(amount, day_for_rate, cur) if amount else 0.0
        except RuntimeError:
            amount_base = 0.0
        deals[deal_id] = {
            "id": deal_id, "dc": created, "dz": closed, "st": sem, "sg": d.get("STAGE_ID"),
            "am": round(amount_base, 2), "ch": channel_of(d),
            "cat": int(num(d.get("CATEGORY_ID"))),
            "uc": d.get("UTM_CAMPAIGN") or None,
            # время создания до минуты (часовой пояс портала) и исходный источник — для склейки с GA4
            "tm": local_minute(d.get("DATE_CREATE") or ""),
            "sid": d.get("SOURCE_ID") or "",
        }
        # на промежуточной стадии успеха — дата последнего перехода (запасная дата успеха)
        if sem == "P" and d.get("STAGE_ID") in win_ids and d.get("MOVED_TIME"):
            deals[deal_id]["mv"] = str(d["MOVED_TIME"])[:10]
        # признаки из первого сообщения клиента считываются один раз — переносим их при обновлении сделки
        old = prev_deals.get(deal_id)
        if old:
            for k in MESSAGE_KEYS + ("wp",):
                if k in old:
                    deals[deal_id][k] = old[k]
        return deal_id

    n = 0
    for pf in passes:
        last_id = 0
        while True:
            j = bx("crm.deal.list", {"order": {"ID": "ASC"}, "filter": {**pf, ">ID": last_id},
                                     "select": select, "start": -1})
            batch = j.get("result", [])
            if not batch:
                break
            for d in batch:
                last_id = add_deal(d)
                n += 1
            if len(batch) < 50:
                break
            time.sleep(0.5)
    log(f"  Битрикс24: получено {n} сделок, всего в базе {len(deals)}")

    # дата успеха: первый переход на стадию успеха по истории стадий (инкрементально)
    hist_at = prev.get("stagehist_synced_at")
    if win_ids:
        h_started = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")
        h_full = full or not hist_at or sig_changed
        since = CONFIG["start_date"] if h_full else \
            (dt.datetime.fromisoformat(hist_at) - dt.timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%S")
        if h_full:
            for d in deals.values():
                d.pop("wp", None)
        try:
            changed = fetch_success_history(deals, win_ids, since)
            hist_at = h_started
            log(f"  Битрикс24: история стадий с {since} — дата успеха уточнена у {changed} сделок")
        except Exception as e:
            WARNINGS.append(f"bitrix: история стадий недоступна ({e}) — дата успеха по последнему переходу")
            log(f"  Битрикс24: история стадий недоступна: {e}")
            if h_full:
                hist_at = None
    else:
        hist_at = None
        for d in deals.values():
            d.pop("wp", None)
    won = 0
    for d in deals.values():
        day = success_day(d, win_ids)
        if day and day != (d.get("dz") if d.get("st") == "S" else None):
            d["ws"] = day
        else:
            d.pop("ws", None)
        if not (d.get("st") == "P" and d.get("sg") in win_ids):
            d.pop("mv", None)
        if not day:
            d.pop("wp", None)  # сделка не успешная — дата перехода не нужна
        won += bool(day)
    log(f"  Битрикс24: успешных сделок {won} (из них на промежуточных стадиях успеха "
        f"{sum(1 for d in deals.values() if d.get('st') == 'P' and d.get('ws'))})")

    categories = {k: v for k, v in all_cats.items() if not cats or int(k) in cats}
    log(f"  Битрикс24: воронки {', '.join(categories.values())}")
    succ = {"success_sig": sig, "stagehist_synced_at": hist_at}
    return sorted(deals.values(), key=lambda d: d["id"]), stages, categories, rev_field, succ


def _cat_key(name) -> str:
    return re.sub(r"[^0-9a-zа-я]", "", str(name).lower().replace("ё", "е"))


def resolve_category_ids(all_cats: dict) -> list:
    """bitrix.category_ids: ID воронок или их названия как в Битрикс24 (например "Чат Бот 2026")."""
    wanted = CONFIG["bitrix"].get("category_ids") or []
    by_name = {_cat_key(v): int(k) for k, v in all_cats.items()}
    ids = []
    for c in wanted:
        if isinstance(c, int) or str(c).strip().isdigit():
            ids.append(int(c))
        elif _cat_key(c) in by_name:
            ids.append(by_name[_cat_key(c)])
        else:
            log(f"  Битрикс24: воронка «{c}» не найдена — пропускаю")
    if wanted and not ids:
        raise RuntimeError("ни одна воронка из bitrix.category_ids не найдена")
    return sorted(set(ids))


def fetch_categories(prev: dict) -> dict:
    """Названия всех воронок сделок: {id: name}."""
    cats = {}
    try:
        j = bx("crm.category.list", {"entityTypeId": 2})
        for c in (j.get("result") or {}).get("categories", []):
            cats[str(c["id"])] = c.get("name") or f"Воронка {c['id']}"
    except Exception:
        try:
            for c in bx("crm.dealcategory.list", {}).get("result", []):
                cats[str(c["ID"])] = c.get("NAME") or f"Воронка {c['ID']}"
            default = bx("crm.dealcategory.default.get", {}).get("result") or {}
            cats["0"] = default.get("NAME") or "Общая"
        except Exception as e:
            log(f"  Битрикс24: не удалось получить воронки: {e}")
            return prev.get("categories", {})
    return cats


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def main():
    password = env("DASHBOARD_PASSWORD")
    full = env("FULL_REFRESH").lower() in ("1", "true", "yes")
    prev = {} if full else load_previous(password)
    if prev and prev.get("base_currency") != CONFIG["base_currency"]:
        log("Сменилась базовая валюта — полная перезагрузка")
        prev, full = {}, True

    today = dt.date.today()
    start_date = dt.date.fromisoformat(CONFIG["start_date"])
    rates = Rates(CONFIG["base_currency"], prev.get("rates", {}))
    ads = prev.get("ads", [])
    errors = []

    prev_via = prev.get("ads_via", {})
    ads_via = dict(prev_via)
    via_names = {"meta_api": "Meta Marketing API", "google_ads_api": "Google Ads API", "windsor": "Windsor.ai"}
    days = int(env("ADS_DAYS") or CONFIG.get("ads_refresh_days", 30))
    for source in ("meta", "google"):
        cfg = CONFIG.get(source, {})
        if not cfg.get("enabled") or not cfg.get("account_id"):
            continue
        # откуда берём данные: напрямую из API площадки, а если его нет или он упал — через Windsor.ai
        candidates = []
        if source == "meta" and cfg.get("source") == "meta_api" and env("META_ACCESS_TOKEN"):
            candidates.append("meta_api")
        if source == "google" and cfg.get("source") == "google_ads_api" and env("GOOGLE_ADS_SA_KEY"):
            candidates.append("google_ads_api")
        if env("WINDSOR_API_KEY"):
            candidates.append("windsor")
        if not candidates:
            log(f"{source}: нет ключей API — пропускаю")
            continue
        exists = any(a["s"] == source and (source != "meta" or "a" in a) for a in ads)
        fresh = None
        for i, via in enumerate(candidates):
            if i == 0:
                # при смене источника данных (или если в истории Meta нет уровня объявлений) — перезагружаем всё
                have = exists and prev_via.get(source, "windsor") == via
                if via == "meta_api":
                    have = have and all("aid" in a for a in ads if a["s"] == "meta")
            else:
                # запасной источник только догружает свежие дни, историю не трогаем
                have = exists
            d_from = start_date if (full or not have) else max(start_date, today - dt.timedelta(days=days))
            log(f"{source}: загрузка {d_from} … {today} ({via_names[via]})")
            try:
                if via == "meta_api":
                    fresh = fetch_meta_api(cfg, d_from, today, rates)
                elif via == "google_ads_api":
                    fresh = fetch_google_api(cfg, d_from, today, rates)
                else:
                    fresh = fetch_ads(source, cfg, d_from, today, rates)
                if i == 0:
                    ads_via[source] = via
                break
            except Exception as e:
                errors.append(f"{source} ({via_names[via]}): {e}")
                log(f"ОШИБКА {source} ({via_names[via]}): {e}")
        if fresh is None:
            continue
        lo = d_from.isoformat()
        ads = [a for a in ads if not (a["s"] == source and a["d"] >= lo)] + fresh
        log(f"{source}: {len(fresh)} строк")

    # Яндекс Директ: Reports API, а без токена или при ошибке — выгрузка отчёта
    # (дни выгрузки заменяются, остальные месяцы остаются из прошлых данных)
    ycfg = CONFIG.get("yandex", {})
    y_done = False
    if ycfg.get("enabled") and ycfg.get("source") == "api" and env("YANDEX_DIRECT_TOKEN"):
        have = any(a["s"] == "yandex" for a in ads) and prev_via.get("yandex") == "yandex_api"
        d_from = start_date if (full or not have) else max(start_date, today - dt.timedelta(days=days))
        log(f"yandex: загрузка {d_from} … {today} (Yandex Direct API)")
        try:
            fresh = fetch_yandex_api(ycfg, d_from, today, rates)
            lo = d_from.isoformat()
            ads = [a for a in ads if not (a["s"] == "yandex" and a["d"] >= lo)] + fresh
            ads_via["yandex"] = "yandex_api"
            y_done = True
            log(f"yandex: {len(fresh)} строк")
        except YandexPending:
            log("yandex: заявка на доступ к API Директа ещё не одобрена — пока беру выгрузку отчёта")
        except Exception as e:
            errors.append(f"yandex (Yandex Direct API): {e}")
            log(f"ОШИБКА yandex (Yandex Direct API): {e}")
    if ycfg.get("enabled") and not y_done:
        if env("YANDEX_DIRECT_ROWS"):
            try:
                y_rows, y_from, y_to = load_yandex_import(rates)
                ads = [a for a in ads if not (a["s"] == "yandex" and y_from <= a["d"] <= y_to)] + y_rows
                log(f"yandex: выгрузка {y_from} … {y_to}, {len(y_rows)} строк")
            except Exception as e:
                errors.append(f"yandex: {e}")
                log(f"ОШИБКА yandex: {e}")
        else:
            log("yandex: нет выгрузки (секрет YANDEX_DIRECT_ROWS) — пропускаю")

    deals, stages, categories = prev.get("deals", []), prev.get("stages", {}), prev.get("categories", {})
    revenue_field = prev.get("revenue_field")
    bitrix_synced = prev.get("bitrix_synced_at")
    succ = {k: prev.get(k) for k in ("success_sig", "stagehist_synced_at")}
    if deals and any("cat" not in d or "tm" not in d for d in deals):
        log("Битрикс24: в сохранённых сделках не хватает полей — перезагружаю все сделки")
        prev = {**prev, "deals": [], "bitrix_synced_at": None}
    if CONFIG["bitrix"].get("enabled") and env("BITRIX_WEBHOOK_URL"):
        try:
            started = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")
            deals, stages, categories, revenue_field, succ = fetch_bitrix(prev, rates, full)
            bitrix_synced = started
            try:
                fetch_first_messages(deals, today)
            except Exception as e:
                errors.append(f"bitrix (сообщения WhatsApp): {e}")
                log(f"ОШИБКА чтения сообщений: {e}")
        except Exception as e:
            errors.append(f"bitrix: {e}")
            log(f"ОШИБКА Битрикс24: {e}")
    elif CONFIG["bitrix"].get("enabled"):
        log("Битрикс24: нет BITRIX_WEBHOOK_URL — пропускаю")

    # --- Google Analytics 4 ---
    ga_cfg = CONFIG.get("ga4", {})
    ga_ev, ga_hr = prev.get("ga_ev", []), prev.get("ga_hr", [])
    ga_property = prev.get("ga_property")
    if ga_cfg.get("enabled") and ga_cfg.get("property_id") and (env("GA4_OAUTH_REFRESH_TOKEN") or env("GOOGLE_ADS_SA_KEY")):
        try:
            ga_ev, ga_hr = fetch_ga4(ga_cfg, prev, full, today)
            ga_property = str(ga_cfg["property_id"])
            log("ga4: готово")
        except Exception as e:
            errors.append(f"ga4: {e}")
            log(f"ОШИБКА GA4: {e}")

    # --- склейка сделок с действиями на сайте ---
    try:
        from attribution import attribute
        attribute(deals, ga_ev, CONFIG)
    except Exception as e:
        errors.append(f"склейка: {e}")
        log(f"ОШИБКА склейки: {type(e).__name__}: {e}")

    ads.sort(key=lambda a: (a["d"], a["s"], a["c"]))
    payload = {
        "version": 1,
        "project": CONFIG.get("project", "Rentacars"),
        "base_currency": CONFIG["base_currency"],
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "bitrix_synced_at": bitrix_synced,
        "sources": {s: bool(CONFIG.get(s, {}).get("enabled")) for s in ("meta", "google", "yandex")},
        "ads_via": ads_via,
        "conversion_labels": {**{s: list(CONFIG.get(s, {}).get("conversion_fields", {}).values())
                                 for s in ("meta", "google")},
                              "yandex": list((CONFIG.get("yandex", {}).get("goals") or {}).values())},
        # правила каналов, по которым посчитаны сделки (меняются — сделки перезагружаются)
        "channel_rules_sig": channel_rules_sig() if bitrix_synced and bitrix_synced != prev.get("bitrix_synced_at")
                             else prev.get("channel_rules_sig"),
        # стадии успеха и синхронизация истории стадий (меняются стадии — история перечитывается)
        **succ,
        "success_stages": CONFIG["bitrix"].get("success_stages") or [],
        "errors": errors + WARNINGS,
        "revenue_field": revenue_field,
        "ads": ads,
        "deals": deals,
        "stages": stages,
        "categories": categories,
        "crm_url": CONFIG["bitrix"].get("portal_url", ""),
        "ga_property": ga_property,
        "ga_ev": ga_ev,
        "ga_hr": ga_hr,
        "ga_key_events": ga_cfg.get("key_events", []),
        "pipeline_rules": CONFIG.get("pipeline_rules", {}),
        "rates": rates.cache,
    }

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if password:
        (OUT_DIR / "data.enc.json").write_text(json.dumps(encrypt(payload, password)), encoding="utf-8")
        (OUT_DIR / "data.json").unlink(missing_ok=True)
        log("Записан docs/data/data.enc.json (зашифрован)")
    elif env("ALLOW_PLAIN_DATA").lower() == "true":
        (OUT_DIR / "data.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        log("ВНИМАНИЕ: данные записаны без шифрования (docs/data/data.json)")
    elif ads or deals:
        log("ОШИБКА: не задан секрет DASHBOARD_PASSWORD — данные не опубликованы, чтобы не выложить их открыто")
        sys.exit(1)
    else:
        log("Данных нет (не заданы секреты) — публикуется дашборд без данных")

    digest = hashlib.sha256(json.dumps(ads).encode()).hexdigest()[:12]
    log(f"Готово: {len(ads)} строк рекламы, {len(deals)} сделок, контрольная сумма {digest}")
    if errors and not ads and not deals:
        sys.exit(1)


if __name__ == "__main__":
    main()
