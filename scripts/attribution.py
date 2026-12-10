"""
Склейка сделок Битрикс24 с действиями на сайте (GA4) и объявлениями Meta.

Для каждой сделки ищется, какое действие на сайте её породило, в порядке надёжности:
  1. code    — код заявки RC-XXXX из первого сообщения клиента совпал с кодом в событии GA4;
  2. ad_code — код объявления Meta (Click-to-WhatsApp) из первого сообщения → ID объявления;
  3. time    — сделка из WhatsApp сайта создана в минуту T, а в окне [T+lo; T+hi] ровно один клик по WhatsApp.
Результат пишется в deal["at"]; поле "ch" (канал по CRM) не меняется — дашборд умеет показывать оба варианта.
"""

import bisect
import datetime as dt


def _minute(s: str):
    try:
        return dt.datetime.strptime(s[:12], "%Y%m%d%H%M")
    except (ValueError, TypeError):
        return None


def site_channel(src: str, med: str) -> str:
    """Канал по источнику/каналу сессии GA4."""
    s, m = (src or "").lower(), (med or "").lower()
    if s in ("fb", "ig", "an", "msg", "facebook", "instagram", "meta", "m.facebook.com", "l.facebook.com",
             "l.instagram.com") and m not in ("organic", "referral"):
        return "meta"
    if s in ("google", "youtube") and m in ("cpc", "ppc", "paid", "paidsearch", "display", "video"):
        return "google"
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

    by_code, clicks = {}, []
    for r in ga_ev or []:
        if r.get("k"):
            by_code.setdefault(r["k"], r)
        if r.get("e") in click_events:
            t = _minute(r.get("m", ""))
            if t:
                clicks.append((t, r))
    clicks.sort(key=lambda x: x[0])
    times = [c[0] for c in clicks]
    used = set()

    for d in sorted(deals, key=lambda x: x.get("tm") or ""):
        at = None
        code = d.get("lc")
        if code and code in by_code:
            at = _from_ga(by_code[code], "code")
        elif d.get("mc") and d["mc"] in meta_codes:
            ad = meta_codes[d["mc"]]
            at = {"via": "ad_code", "src": "fb", "med": "ctwa", "camp": ad.get("campaign", ""),
                  "ad": ad.get("ad_id", ""), "adn": ad.get("ad_name", ""), "ch": "meta", "t": d.get("tm", "")}
        elif site_sids and d.get("sid") in site_sids and d.get("tm"):
            t = _minute(d["tm"])
            if t and times:
                i = bisect.bisect_left(times, t + dt.timedelta(minutes=lo))
                j = bisect.bisect_right(times, t + dt.timedelta(minutes=hi))
                cands = [k for k in range(i, j) if k not in used]
                total = sum(clicks[k][1].get("n", 1) for k in cands)
                if len(cands) == 1 and total == 1:
                    used.add(cands[0])
                    at = _from_ga(clicks[cands[0]][1], "time")
        if at:
            d["at"] = at
        else:
            d.pop("at", None)
