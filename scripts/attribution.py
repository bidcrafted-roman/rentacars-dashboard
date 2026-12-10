"""
Склейка сделок Битрикс24 с действиями на сайте (GA4) и объявлениями Meta.

Для каждой сделки ищется источник, в порядке надёжности:
  1. code    — код заявки RC-XXXX из первого сообщения клиента совпал с кодом в событии GA4
               (даёт источник/канал, кампанию, объявление, страницу входа и время клика);
  2. ad_code — код объявления Meta «(M7)» из готового сообщения Click-to-WhatsApp → ID объявления (config);
  3. fb_link — в первом сообщении ссылка fb.me: клиент пришёл из объявления Meta «написать в WhatsApp»;
  4. time    — сделка с номера сайта создана в минуту T, а в окне [T+lo; T+hi] ровно один клик по WhatsApp;
  5. promo   — промокод сайта для Google/Яндекс (GOOG0625 / YAND0625) в первом сообщении.
Результат пишется в deal["at"]. Поле "ch" (канал по CRM) не меняется — дашборд показывает оба варианта.
"""

import bisect
import datetime as dt

META_SOURCES = {"fb", "ig", "an", "msg", "facebook", "instagram", "meta",
                "m.facebook.com", "l.facebook.com", "lm.facebook.com", "l.instagram.com"}
YANDEX_SOURCES = {"yandex", "yadirect", "ya_direct", "ydirect", "direct.yandex.ru", "yabs.yandex.ru", "yabs.yandex.kz"}
PAID_MEDIUMS = ("cpc", "ppc", "paid", "paidsearch", "display", "video", "cpm")


def _minute(s: str):
    try:
        return dt.datetime.strptime(str(s)[:12], "%Y%m%d%H%M")
    except (ValueError, TypeError):
        return None


def site_channel(src: str, med: str) -> str:
    """Канал по источнику/каналу сессии GA4: meta, google, yandex или other."""
    s, m = (src or "").lower(), (med or "").lower()
    if s in META_SOURCES and m not in ("organic", "referral"):
        return "meta"
    if s in ("google", "youtube") and m in PAID_MEDIUMS:
        return "google"
    if s in YANDEX_SOURCES and m in PAID_MEDIUMS:
        return "yandex"
    return "other"


def _from_ga(row: dict, via: str) -> dict:
    at = {"via": via, "src": row.get("s", ""), "med": row.get("md", ""), "camp": row.get("c", ""),
          "ev": row.get("e", ""), "t": row.get("m", "")}
    if row.get("ac"):
        at["ad"] = row["ac"]
    if row.get("lp"):
        at["lp"] = row["lp"]
    at["ch"] = site_channel(at["src"], at["med"])
    return at


def attribute(deals: list, ga_ev: list, cfg: dict) -> None:
    acfg = cfg.get("attribution", {}) or {}
    click_events = set(acfg.get("click_events", ["click_wa", "wa_lead"]))
    site_sids = set(acfg.get("site_whatsapp_source_ids", []))
    lo, hi = acfg.get("time_window_min", [-10, 2])
    meta_codes = acfg.get("meta_ad_codes", {}) or {}
    promo = {k.upper(): v for k, v in (acfg.get("promo_codes") or {}).items()}

    # события GA4: по коду заявки и клики по WhatsApp по времени
    by_code, clicks = {}, []
    for r in ga_ev or []:
        if r.get("k"):
            by_code.setdefault(r["k"], r)
        if r.get("e") in click_events and not r.get("k"):
            t = _minute(r.get("m", ""))
            if t:
                clicks.append((t, r))
    clicks.sort(key=lambda x: x[0])
    times = [c[0] for c in clicks]
    used = set()

    def time_match(d):
        t = _minute(d.get("tm"))
        if not t or not times:
            return None
        i = bisect.bisect_left(times, t + dt.timedelta(minutes=lo))
        j = bisect.bisect_right(times, t + dt.timedelta(minutes=hi))
        cands = [k for k in range(i, j) if k not in used]
        if len(cands) == 1 and clicks[cands[0]][1].get("n", 1) == 1:
            used.add(cands[0])
            return _from_ga(clicks[cands[0]][1], "time")
        return None

    for d in sorted(deals, key=lambda x: x.get("tm") or ""):
        at = None
        if d.get("lc") and d["lc"] in by_code:
            at = _from_ga(by_code[d["lc"]], "code")
        elif d.get("mc") and d["mc"] in meta_codes:
            ad = meta_codes[d["mc"]]
            at = {"via": "ad_code", "src": "fb", "med": "ctwa", "camp": ad.get("campaign", ""),
                  "ad": str(ad.get("ad_id", "")), "adn": ad.get("ad_name", ""), "ch": "meta", "t": d.get("tm", "")}
        elif d.get("fb"):
            at = {"via": "fb_link", "src": "fb", "med": "ctwa", "camp": "", "ch": "meta", "t": d.get("tm", "")}
        else:
            if site_sids and d.get("sid") in site_sids:
                at = time_match(d)
            if not at and d.get("pc") in promo:
                p = promo[d["pc"]]
                at = {"via": "promo", "src": p.get("src", ""), "med": p.get("med", ""), "camp": "",
                      "ch": site_channel(p.get("src", ""), p.get("med", "")), "t": d.get("tm", "")}
        if at:
            d["at"] = at
        else:
            d.pop("at", None)
