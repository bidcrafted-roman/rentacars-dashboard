/* Rentacars — дашборд рекламы (Meta Ads, Google Ads) и сделок Битрикс24 */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const PW_KEY = 'rentacars_dash_pw';

/* ------------------------------------------------------------------ даты */
const DAY = 86400000;
const toMs = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const toStr = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (s, n) => toStr(toMs(s) + n * DAY);
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY) + 1;
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
function addMonths(s, n) {
  const y = +s.slice(0, 4), m = +s.slice(5, 7) - 1 + n, d = +s.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return toStr(Date.UTC(y, m, Math.min(d, last)));
}
const monthStart = (s) => s.slice(0, 8) + '01';
const monthEnd = (s) => addDays(addMonths(monthStart(s), 1), -1);
function weekStart(s) {
  const wd = (new Date(toMs(s)).getUTCDay() + 6) % 7; // пн = 0
  return addDays(s, -wd);
}
function* eachDay(from, to) {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d;
}
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const MONTHS_FULL = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const fmtDate = (s, year = true) => `${+s.slice(8, 10)} ${MONTHS[+s.slice(5, 7) - 1]}${year ? ' ' + s.slice(0, 4) : ''}`;
function fmtRange(a, b) {
  if (a === b) return fmtDate(a);
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  return `${fmtDate(a, !sameYear)} — ${fmtDate(b)}`;
}
const plural = (n, f) => f[(n % 10 === 1 && n % 100 !== 11) ? 0 : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) ? 1 : 2];
const daysWord = (n) => `${n} ${plural(n, ['день', 'дня', 'дней'])}`;

/* ------------------------------------------------------------------ формат */
let CUR = 'USD';
const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const moneyFmt = {};
function money(v) {
  const dec = Math.abs(v) < 100 ? 2 : 0;
  const k = CUR + dec;
  moneyFmt[k] ||= new Intl.NumberFormat('ru-RU', { style: 'currency', currency: CUR, minimumFractionDigits: dec, maximumFractionDigits: dec });
  return moneyFmt[k].format(v);
}
const ok = (v) => v !== null && v !== undefined && Number.isFinite(v);
function fmt(v, type) {
  if (!ok(v)) return '—';
  switch (type) {
    case 'money': return money(v);
    case 'pct': return (v * 100).toLocaleString('ru-RU', { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + '%';
    case 'dec': return nf1.format(v);
    default: return nf0.format(v);
  }
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------------------------------------------ метрики */
// dir: 1 — рост хорошо, -1 — рост плохо, 0 — нейтрально
const METRICS = {
  sp:  { name: 'Расход', type: 'money', dir: 0 },
  im:  { name: 'Показы', type: 'int', dir: 1 },
  cl:  { name: 'Клики', type: 'int', dir: 1 },
  ctr: { name: 'CTR', type: 'pct', dir: 1 },
  cpc: { name: 'Цена клика (CPC)', type: 'money', dir: -1 },
  cv:  { name: 'Конверсии', type: 'dec', dir: 1 },
  cr:  { name: 'Коэф. конверсии (CR)', type: 'pct', dir: 1 },
  cpa: { name: 'Стоимость конверсии', type: 'money', dir: -1 },
  dl:  { name: 'Новые сделки', type: 'int', dir: 1 },
  dla: { name: 'Все новые сделки', type: 'int', dir: 1 },
  l2d: { name: 'Конверсия → сделка', type: 'pct', dir: 1 },
  cpd: { name: 'Стоимость сделки', type: 'money', dir: -1 },
  dw:  { name: 'Успешные сделки', type: 'int', dir: 1 },
  rev: { name: 'Выручка', type: 'money', dir: 1 },
  cpw: { name: 'Стоимость продажи', type: 'money', dir: -1 },
  drr: { name: 'ДРР', type: 'pct', dir: -1 },
  // сайт (GA4) и склейка
  ss: { name: 'Сессии', type: 'int', dir: 1 },
  wa: { name: 'Клики WhatsApp', type: 'int', dir: 1 },
  call: { name: 'Клики по телефону', type: 'int', dir: 1 },
  form: { name: 'Отправленные формы', type: 'int', dir: 1 },
  pay: { name: 'Оплаты на сайте', type: 'int', dir: 1 },
  scr: { name: 'Конверсия сайта', type: 'pct', dir: 1 },
  dm: { name: 'Сделки с источником', type: 'int', dir: 1 },
  dmp: { name: 'Доля WhatsApp-сделок с источником', type: 'pct', dir: 1 },
  dmw: { name: 'Успешные из них', type: 'int', dir: 1 },
  dmr: { name: 'Выручка с них', type: 'money', dir: 1 },
};
const SITE_KPI = ['ss', 'wa', 'call', 'form', 'pay', 'scr', 'dm', 'dmp'];
const ADS_KPI = ['sp', 'im', 'cl', 'ctr', 'cpc', 'cv', 'cr', 'cpa'];
const CRM_KPI = ['dl', 'dla', 'l2d', 'cpd', 'dw', 'rev', 'cpw', 'drr'];
const CH_NAME = { meta: 'Meta Ads', google: 'Google Ads', yandex: 'Яндекс Директ', other: 'Другие источники' };
const CH_FROM = { meta: 'Из Meta Ads', google: 'Из Google Ads', yandex: 'Из Яндекс Директа' };
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const CH_COLOR = { meta: '--s-meta', google: '--s-google', yandex: '--s-yandex', other: '--s-other' };
/** Рекламные каналы; CHS — те из них, что есть в данных (реклама или сделки). */
const AD_CH = ['meta', 'google', 'yandex'];
let CHS = ['meta', 'google'];

/* ------------------------------------------------------------------ состояние */
const S = {
  data: null, demo: false,
  from: null, to: null, preset: '7d',
  cmp: 'prev', cmpFrom: null, cmpTo: null,
  channel: 'all', pipeline: 'all', metric: 'sp', gran: 'day',
  sort: { key: 'sp', dir: -1 }, search: '',
  attr: 'crm', siteEv: 'wa', siteGran: 'hour', srcGroup: 'sm', jSearch: '',
  sortSrc: { key: 'ss', dir: -1 }, sortAds: { key: 'sp', dir: -1 },
};
let IDX = null;
let chart = null;

// Успешная сделка: финальная успешная стадия или стадия из bitrix.success_stages («Предоплата/Бронь» и т. п.).
// ws — дата успеха (первый переход на стадию успеха), если она не совпадает с датой закрытия.
const isWon = (x) => !!x.ws || x.st === 'S';
const wonDay = (x) => x.ws || (x.st === 'S' ? x.dz : null);
const inWork = (x) => x.st === 'P' && !x.ws;

/** Воронка для строки рекламы по правилам из config.json (pipeline_rules). '' — без воронки. */
function assignPipelines(data) {
  const rules = data.pipeline_rules || {};
  const cache = new Map();
  for (const r of data.ads) {
    const key = r.s + '|' + r.c + '|' + (r.a || '');
    if (!cache.has(key)) {
      const text = (r.c + ' ' + (r.a || '')).toLowerCase();
      let p = null;
      for (const rule of rules.rules || []) {
        if (rule.source && rule.source !== r.s) continue;
        if ((rule.match || []).some((m) => text.includes(String(m).toLowerCase()))) { p = String(rule.pipeline); break; }
      }
      if (p === null && rules.default && rules.default[r.s] !== null && rules.default[r.s] !== undefined) p = String(rules.default[r.s]);
      cache.set(key, p ?? '');
    }
    r.p = cache.get(key);
  }
}

function buildIndex(data) {
  assignPipelines(data);
  const ads = new Map(), dc = new Map(), dz = new Map();
  const push = (m, k, v) => { if (!k) return; let a = m.get(k); if (!a) m.set(k, a = []); a.push(v); };
  let min = null, max = null;
  for (const r of data.ads) {
    push(ads, r.d, r);
    if (!min || r.d < min) min = r.d;
    if (!max || r.d > max) max = r.d;
  }
  for (const d of data.deals) {
    push(dc, d.dc, d);
    // итог сделки: успех — в день успеха, провал — в день закрытия
    push(dz, wonDay(d) || (d.st === 'F' ? d.dz : null), d);
    if (d.dc && (!min || d.dc < min)) min = d.dc;
  }
  // GA4: события по минутам и сессии по часам, сгруппированные по дате
  const gaEv = new Map(), gaHr = new Map();
  const isoOf = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  for (const r of data.ga_ev || []) { r.d = isoOf(r.m); r.ch = siteChannel(r.s, r.md); r.g = EVENT_GROUP[r.e] || null; push(gaEv, r.d, r); }
  for (const r of data.ga_hr || []) { r.d = isoOf(r.h); r.ch = siteChannel(r.s, r.md); push(gaHr, r.d, r); }
  const adName = new Map();
  for (const r of data.ads) if (r.aid) adName.set(r.aid, { ad: r.ad, c: r.c, a: r.a });
  return { ads, dc, dz, gaEv, gaHr, adName, min: min || todayStr(), max: max || todayStr() };
}

/* ------------------------------------------------------------------ сайт (GA4) */
const META_SRC = new Set(['fb', 'ig', 'an', 'msg', 'facebook', 'instagram', 'meta', 'm.facebook.com', 'l.facebook.com', 'lm.facebook.com', 'l.instagram.com']);
const YANDEX_SRC = new Set(['yandex', 'yadirect', 'ya_direct', 'ydirect', 'direct.yandex.ru', 'yabs.yandex.ru', 'yabs.yandex.kz']);
const PAID_MED = ['cpc', 'ppc', 'paid', 'paidsearch', 'display', 'video', 'cpm'];
function siteChannel(src, med) {
  const s = (src || '').toLowerCase(), m = (med || '').toLowerCase();
  if (META_SRC.has(s) && m !== 'organic' && m !== 'referral') return 'meta';
  if ((s === 'google' || s === 'youtube') && PAID_MED.includes(m)) return 'google';
  if (YANDEX_SRC.has(s) && PAID_MED.includes(m)) return 'yandex';
  return 'other';
}
// группы ключевых событий GA4 (wa_lead дублирует click_wa и нужен только для кода заявки)
const SITE_GROUPS = {
  ss: { name: 'Сессии' },
  wa: { name: 'Клики WhatsApp', ev: ['click_wa'] },
  call: { name: 'Клики по телефону', ev: ['click_num'] },
  form: { name: 'Отправленные формы', ev: ['RC Sent Form 2026', 'form_bron', 'form_contacts'] },
  pay: { name: 'Оплаты на сайте', ev: ['pay_success', 'purchase'] },
  dm: { name: 'Сделки с источником' },
};
const EVENT_GROUP = {};
for (const [g, v] of Object.entries(SITE_GROUPS)) for (const e of v.ev || []) EVENT_GROUP[e] = g;
const VIA_NAME = { code: 'код заявки', ad_code: 'код объявления', fb_link: 'ссылка fb.me', time: 'по времени клика', promo: 'промокод сайта' };
const EV_NAME = { click_wa: 'WhatsApp', wa_lead: 'WhatsApp', click_num: 'Телефон', 'RC Sent Form 2026': 'Форма', form_bron: 'Форма', form_contacts: 'Форма', pay_success: 'Оплата', purchase: 'Оплата', click_instagram: 'Instagram' };
const isWaDeal = (x) => /WZ/i.test(x.sid || '');

const chMatch = (ch, filter) => filter === 'all' ? true : ch === filter;
const catOk = (x, pl = S.pipeline) => pl === 'all' || String(x.cat) === pl;
const adOk = (r, channel = S.channel, pl = S.pipeline) => chMatch(r.s, channel) && (pl === 'all' || r.p === pl);
let PIPELINES = []; // [[id, name]]
const pipelineName = (id) => (id === '' ? 'Без воронки' : (PIPELINES.find(([k]) => k === String(id)) || [null, `Воронка ${id}`])[1]);
const adDeal = (ch, filter) => filter === 'all' ? AD_CH.includes(ch) : ch === filter;
/** Канал сделки: по CRM или уточнённый по сайту (если сделка склеена с действием на сайте). */
const dealCh = (x) => (S.attr === 'site' && x.at ? x.at.ch : x.ch);

/** Все метрики за период по каналу (all | meta | google) и воронке (all | id | '' — без воронки). */
function metricsFor(from, to, channel = S.channel, pl = S.pipeline) {
  const a = { sp: 0, im: 0, cl: 0, cv: 0, x: {}, cvBy: {}, dl: 0, dla: 0, dw: 0, df: 0, rev: 0 };
  if (!from || !to || from > to) return derive(a);
  for (const d of eachDay(from, to)) {
    const rows = IDX.ads.get(d);
    if (rows) for (const r of rows) {
      if (!adOk(r, channel, pl)) continue;
      a.sp += r.sp; a.im += r.im; a.cl += r.cl; a.cv += r.cv;
      a.cvBy[r.s] = (a.cvBy[r.s] || 0) + r.cv;
      if (r.x) for (const k in r.x) a.x[k] = (a.x[k] || 0) + r.x[k];
    }
    const cr = IDX.dc.get(d);
    if (cr) for (const x of cr) {
      if (!catOk(x, pl)) continue;
      a.dla++;
      if (adDeal(dealCh(x), channel)) a.dl++;
    }
    const cz = IDX.dz.get(d);
    if (cz) for (const x of cz) {
      if (!catOk(x, pl) || !adDeal(dealCh(x), channel)) continue;
      if (isWon(x)) { a.dw++; a.rev += x.am || 0; }
      else if (x.st === 'F') a.df++;
    }
  }
  return derive(a);
}
function derive(a) {
  const div = (x, y) => (y ? x / y : null);
  return {
    ...a,
    ctr: div(a.cl, a.im), cpc: div(a.sp, a.cl), cr: div(a.cv, a.cl), cpa: div(a.sp, a.cv),
    cpd: div(a.sp, a.dl), cpw: div(a.sp, a.dw), drr: div(a.sp, a.rev), l2d: div(a.dl, a.cv),
  };
}

function deltaHtml(cur, prev, key) {
  if (!ok(cur) || !ok(prev) || prev === 0) return '<span class="delta flat">—</span>';
  const ch = (cur - prev) / Math.abs(prev);
  const dir = METRICS[key].dir;
  const cls = Math.abs(ch) < 0.005 ? 'flat' : dir === 0 ? 'flat' : (ch > 0) === (dir > 0) ? 'good' : 'bad';
  const arrow = ch > 0.005 ? '▲' : ch < -0.005 ? '▼' : '';
  const pct = Math.abs(ch * 100);
  return `<span class="delta ${cls}">${arrow} ${pct >= 1000 ? nf0.format(pct) : nf1.format(pct)}%</span>`;
}

/* ------------------------------------------------------------------ периоды */
function applyPreset(p) {
  const t = todayStr();
  const map = {
    today: [t, t],
    yesterday: [addDays(t, -1), addDays(t, -1)],
    '7d': [addDays(t, -6), t],
    '30d': [addDays(t, -29), t],
    month: [monthStart(t), t],
    prev_month: [monthStart(addMonths(monthStart(t), -1)), addDays(monthStart(t), -1)],
    year: [t.slice(0, 4) + '-01-01', t],
  };
  [S.from, S.to] = map[p];
  S.preset = p;
}
function compareRange() {
  const { from, to } = S;
  switch (S.cmp) {
    case 'prev': { const L = daysBetween(from, to); const e = addDays(from, -1); return [addDays(e, -(L - 1)), e]; }
    case 'week': return [addDays(from, -7), addDays(to, -7)];
    case 'month': {
      // целый месяц сравниваем с целым прошлым месяцем
      if (from === monthStart(from) && to === monthEnd(from)) { const f = addMonths(from, -1); return [f, monthEnd(f)]; }
      return [addMonths(from, -1), addMonths(to, -1)];
    }
    case 'year': return [addMonths(from, -12), addMonths(to, -12)];
    case 'custom': return [S.cmpFrom, S.cmpTo];
    default: return [null, null];
  }
}

/* ------------------------------------------------------------------ URL */
function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (re.test(h.get('from') || '') && re.test(h.get('to') || '')) { S.from = h.get('from'); S.to = h.get('to'); S.preset = null; }
  else applyPreset(h.get('p') || '7d');
  if (h.get('cmp')) S.cmp = h.get('cmp');
  if (re.test(h.get('cf') || '') && re.test(h.get('ct') || '')) { S.cmpFrom = h.get('cf'); S.cmpTo = h.get('ct'); }
  if (h.get('ch')) S.channel = h.get('ch');
  S.pipeline = h.get('pl') || 'all';
  if (h.get('m') && METRICS[h.get('m')] && !SITE_KEYS.has(h.get('m'))) S.metric = h.get('m');
  if (h.get('g')) S.gran = h.get('g');
  S.attr = h.get('at') === 'site' ? 'site' : 'crm';
  if (SITE_GROUPS[h.get('se')]) S.siteEv = h.get('se');
  if (['minute', 'hour', 'day', 'week'].includes(h.get('sg'))) S.siteGran = h.get('sg');
}
function writeHash() {
  const h = new URLSearchParams();
  if (S.preset) h.set('p', S.preset); else { h.set('from', S.from); h.set('to', S.to); }
  h.set('cmp', S.cmp);
  if (S.cmp === 'custom') { h.set('cf', S.cmpFrom); h.set('ct', S.cmpTo); }
  if (S.channel !== 'all') h.set('ch', S.channel);
  if (S.pipeline !== 'all') h.set('pl', S.pipeline);
  h.set('m', S.metric); h.set('g', S.gran);
  if (S.attr === 'site') h.set('at', 'site');
  h.set('se', S.siteEv); h.set('sg', S.siteGran);
  if (S.demo) h.set('demo', '1');
  history.replaceState(null, '', '#' + h.toString());
}

/* ------------------------------------------------------------------ рендер */
function render() {
  if (S.from > S.to) [S.from, S.to] = [S.to, S.from];
  const [cf, ct] = compareRange();
  const hasCmp = S.cmp !== 'none' && cf && ct;
  if (S.cmp !== 'custom') { S.cmpFrom = cf; S.cmpTo = ct; }
  writeHash();

  // контролы
  $$('#presets button').forEach((b) => b.classList.toggle('on', b.dataset.p === S.preset));
  $('#from').value = S.from; $('#to').value = S.to;
  $('#cmp-mode').value = S.cmp;
  $('#cmp-dates').hidden = S.cmp === 'none';
  $('#cmp-from').disabled = $('#cmp-to').disabled = S.cmp !== 'custom';
  $('#cmp-from').value = cf || ''; $('#cmp-to').value = ct || '';
  $('#channel').value = S.channel;
  if (S.pipeline !== 'all' && !PIPELINES.some(([id]) => id === S.pipeline)) S.pipeline = 'all';
  $('#pipeline').value = S.pipeline;
  $('#attr').value = S.attr;
  $$('#gran button').forEach((b) => b.classList.toggle('on', b.dataset.g === S.gran));

  const L = daysBetween(S.from, S.to);
  let cap = `${fmtRange(S.from, S.to)} · ${daysWord(L)}`;
  if (hasCmp) cap += `  ·  сравнение: ${fmtRange(cf, ct)} · ${daysWord(daysBetween(cf, ct))}`;
  if (S.channel !== 'all') cap += `  ·  ${CH_NAME[S.channel]}`;
  if (S.pipeline !== 'all') cap += `  ·  воронка «${pipelineName(S.pipeline)}»`;
  if (S.attr === 'site') cap += '  ·  источник сделок уточнён по сайту';
  $('#period-caption').textContent = cap;

  const cur = metricsFor(S.from, S.to);
  const prev = hasCmp ? metricsFor(cf, ct) : null;

  renderKpis('#kpi-ads', ADS_KPI, cur, prev);
  renderKpis('#kpi-crm', CRM_KPI.filter((k) => k !== 'dla' || S.channel === 'all'), cur, prev);
  renderChart(cf, ct, hasCmp);
  renderChannels(cf, ct, hasCmp);
  renderCampaigns(cf, ct, hasCmp);
  renderPipelines(cf, ct, hasCmp);
  renderDeals(cf, ct, hasCmp);
  renderStages();
  renderSite(cf, ct, hasCmp);
  renderDays();
}

function renderKpis(sel, keys, cur, prev) {
  $(sel).innerHTML = keys.map((k) => {
    const m = METRICS[k];
    let extra = '';
    if (k === 'cv') {
      const parts = S.channel === 'all'
        ? Object.entries(cur.cvBy).map(([ch, v]) => [CH_NAME[ch]?.replace(' Ads', '') || ch, v])
        : Object.entries(cur.x);
      if (parts.length > 1) extra = `<div class="k-cmp">${parts.map(([n, v]) => `${esc(n)}: ${fmt(v, 'dec')}`).join(' · ')}</div>`;
    }
    const cmp = prev ? `<div class="k-cmp">${deltaHtml(cur[k], prev[k], k)}<span>было ${fmt(prev[k], m.type)}</span></div>` : '';
    return `<button class="kpi ${S.metric === k ? 'on' : ''}" data-k="${k}" title="Показать на графике">
      <div class="k-name">${m.name}</div><div class="k-val">${fmt(cur[k], m.type)}</div>${cmp}${extra}</button>`;
  }).join('');
}

/* --- график */
function buckets(from, to, gran) {
  const out = [];
  if (!from || !to) return out;
  let d = gran === 'week' ? weekStart(from) : gran === 'month' ? monthStart(from) : from;
  while (d <= to) {
    const next = gran === 'week' ? addDays(d, 7) : gran === 'month' ? addMonths(d, 1) : addDays(d, 1);
    const a = d < from ? from : d;
    const b = addDays(next, -1) > to ? to : addDays(next, -1);
    out.push([a, b]);
    d = next;
  }
  return out;
}
function bucketLabel([a, b], gran) {
  if (gran === 'month') return `${MONTHS_FULL[+a.slice(5, 7) - 1]} ${a.slice(0, 4)}`;
  if (gran === 'week') return fmtRange(a, b);
  return fmtDate(a);
}

function renderChart(cf, ct, hasCmp) {
  const key = S.metric, m = METRICS[key];
  $('#chart-metric').value = key;
  $('#chart-title').textContent = `Динамика: ${m.name}`;
  const cb = buckets(S.from, S.to, S.gran);
  const datasets = [];
  const legend = [];
  const line = (label, color, data, dash, meta) => ({
    label, data, borderColor: color, backgroundColor: color, borderWidth: 2, borderDash: dash ? [5, 4] : [],
    pointRadius: cb.length === 1 ? 4 : 0, pointHoverRadius: 4, pointHitRadius: 12, tension: 0.25, spanGaps: true, _meta: meta,
  });

  if (!hasCmp && S.channel === 'all') {
    for (const ch of CHS) {
      const col = css(CH_COLOR[ch]);
      datasets.push(line(CH_NAME[ch], col, cb.map(([a, b]) => metricsFor(a, b, ch)[key]), false, cb));
      legend.push(`<span><i style="border-color:${col}"></i>${CH_NAME[ch]}</span>`);
    }
  } else {
    const col = css('--accent');
    const name = S.channel === 'all' ? 'Все каналы' : CH_NAME[S.channel];
    datasets.push(line(`${name}: ${fmtRange(S.from, S.to)}`, col, cb.map(([a, b]) => metricsFor(a, b)[key]), false, cb));
    legend.push(`<span><i style="border-color:${col}"></i>${fmtRange(S.from, S.to)}</span>`);
    if (hasCmp) {
      const pb = buckets(cf, ct, S.gran);
      const data = cb.map((_, i) => (pb[i] ? metricsFor(pb[i][0], pb[i][1])[key] : null));
      const cc = css('--s-compare');
      datasets.push(line(`Сравнение: ${fmtRange(cf, ct)}`, cc, data, true, pb));
      legend.push(`<span><i class="dash" style="border-color:${cc}"></i>${fmtRange(cf, ct)} (сравнение)</span>`);
    }
  }
  $('#chart-legend').innerHTML = legend.join('');

  const grid = css('--grid'), muted = css('--muted'), text = css('--text'), surface = css('--surface'), border = css('--axis');
  const cfg = {
    type: 'line',
    data: { labels: cb.map((b) => bucketLabel(b, S.gran)), datasets },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: surface, titleColor: text, bodyColor: text, borderColor: border, borderWidth: 1,
          padding: 10, boxPadding: 4, usePointStyle: true,
          callbacks: {
            title: (items) => items.length ? items[0].label : '',
            label: (it) => {
              const meta = it.dataset._meta?.[it.dataIndex];
              const when = meta && it.dataset.borderDash.length ? ` (${bucketLabel(meta, S.gran)})` : '';
              const lbl = it.dataset.label.split(':')[0];
              return ` ${lbl}${when}: ${fmt(it.raw, m.type)}`;
            },
          },
        },
      },
      scales: {
        x: { grid: { display: false }, border: { color: border }, ticks: { color: muted, maxRotation: 0, autoSkipPadding: 16 } },
        y: {
          beginAtZero: true, grid: { color: grid }, border: { display: false },
          ticks: { color: muted, maxTicksLimit: 6, callback: (v) => fmt(v, m.type === 'dec' ? 'int' : m.type) },
        },
      },
    },
  };
  if (chart) chart.destroy();
  chart = new Chart($('#chart'), cfg);
}

/* --- таблицы */
function cell(cur, prev, key, hasCmp) {
  const t = METRICS[key].type;
  return `<td>${fmt(cur[key], t)}${hasCmp ? `<span class="sub">${deltaHtml(cur[key], prev[key], key)}</span>` : ''}</td>`;
}
const dot = (ch) => `<span class="dot" style="background:var(${CH_COLOR[ch]})"></span>`;

function renderChannels(cf, ct, hasCmp) {
  const cols = ['sp', 'im', 'cl', 'ctr', 'cpc', 'cv', 'cr', 'cpa', 'dl', 'cpd', 'dw', 'rev', 'drr'];
  const head = `<thead><tr><th>Канал</th>${cols.map((k) => `<th>${METRICS[k].name}</th>`).join('')}</tr></thead>`;
  const rows = [...CHS, 'all'].map((ch) => {
    const cur = metricsFor(S.from, S.to, ch), prev = hasCmp ? metricsFor(cf, ct, ch) : null;
    const name = ch === 'all' ? 'Итого' : `${dot(ch)}${CH_NAME[ch]}`;
    return `<tr class="${ch === 'all' ? 'total' : ''}"><td>${name}</td>${cols.map((k) => cell(cur, prev, k, hasCmp)).join('')}</tr>`;
  });
  $('#t-channels').innerHTML = head + '<tbody>' + rows.join('') + '</tbody>';
}

function campaignAgg(from, to) {
  const m = new Map();
  if (!from || !to) return m;
  for (const d of eachDay(from, to)) {
    const rows = IDX.ads.get(d);
    if (!rows) continue;
    for (const r of rows) {
      if (!adOk(r)) continue;
      const k = r.s + '|' + r.c;
      let a = m.get(k);
      if (!a) m.set(k, a = { s: r.s, c: r.c, sp: 0, im: 0, cl: 0, cv: 0, x: {}, dl: 0, dw: 0, rev: 0, ps: new Set() });
      a.sp += r.sp; a.im += r.im; a.cl += r.cl; a.cv += r.cv;
      a.ps.add(r.p);
    }
  }
  for (const [k, a] of m) m.set(k, derive(a));
  return m;
}
function renderCampaigns(cf, ct, hasCmp) {
  const cur = campaignAgg(S.from, S.to), prev = hasCmp ? campaignAgg(cf, ct) : new Map();
  const cols = ['sp', 'im', 'cl', 'ctr', 'cpc', 'cv', 'cr', 'cpa'];
  const { key, dir } = S.sort;
  const q = S.search.toLowerCase();
  const empty = derive({ sp: 0, im: 0, cl: 0, cv: 0 });
  let list = [...cur.entries()].filter(([, a]) => !q || a.c.toLowerCase().includes(q));
  list.sort(([, a], [, b]) => {
    if (key === 'c') return a.c.localeCompare(b.c, 'ru') * dir;
    const va = ok(a[key]) ? a[key] : -Infinity, vb = ok(b[key]) ? b[key] : -Infinity;
    return (va - vb) * dir;
  });
  const th = (k, n) => `<th data-sort="${k}" class="${key === k ? 'sorted' + (dir > 0 ? ' asc' : '') : ''}">${n}</th>`;
  const head = `<thead><tr>${th('c', 'Кампания')}${cols.map((k) => th(k, METRICS[k].name)).join('')}</tr></thead>`;
  const body = list.map(([k, a]) => {
    const p = prev.get(k) || empty;
    const pls = PIPELINES.length > 1 ? `<span class="sub muted">${esc([...a.ps].map(pipelineName).join(', '))}</span>` : '';
    return `<tr><td class="name" title="${esc(a.c)}">${dot(a.s)}${esc(a.c)}${pls}</td>${cols.map((c) => cell(a, p, c, hasCmp)).join('')}</tr>`;
  }).join('') || `<tr><td colspan="${cols.length + 1}" class="muted">Нет данных за период</td></tr>`;
  $('#t-campaigns').innerHTML = head + '<tbody>' + body + '</tbody>';
}

function dealStats(from, to) {
  const out = {};
  for (const ch of [...AD_CH, 'other']) out[ch] = { n: 0, p: 0, w: 0, f: 0, rev: 0 };
  if (!from || !to) return out;
  for (const d of eachDay(from, to)) {
    for (const x of IDX.dc.get(d) || []) { if (!catOk(x)) continue; const o = out[dealCh(x)] || out.other; o.n++; if (inWork(x)) o.p++; }
    for (const x of IDX.dz.get(d) || []) {
      if (!catOk(x)) continue;
      const o = out[dealCh(x)] || out.other;
      if (isWon(x)) { o.w++; o.rev += x.am || 0; } else if (x.st === 'F') o.f++;
    }
  }
  return out;
}
function renderDeals(cf, ct, hasCmp) {
  const cur = dealStats(S.from, S.to), prev = hasCmp ? dealStats(cf, ct) : null;
  const spend = Object.fromEntries(CHS.map((ch) => [ch, metricsFor(S.from, S.to, ch).sp]));
  const td = (v, p, type, dir) => {
    let d = '';
    if (hasCmp) {
      const k = dir > 0 ? 'dl' : 'cpd';
      d = `<span class="sub">${deltaHtml(v, p, k)}</span>`;
    }
    return `<td>${fmt(v, type)}${d}</td>`;
  };
  const head = '<thead><tr><th>Источник</th><th>Новые</th><th>Из них в работе</th><th>Успешные</th><th>Проваленные</th><th>Выручка</th><th>Стоимость сделки</th></tr></thead>';
  const tot = { n: 0, p: 0, w: 0, f: 0, rev: 0 }, ptot = { n: 0, p: 0, w: 0, f: 0, rev: 0 };
  const rows = [...CHS, 'other'].map((ch) => {
    const c = cur[ch], p = prev ? prev[ch] : {};
    for (const k in tot) { tot[k] += c[k]; if (prev) ptot[k] += p[k]; }
    const cpd = spend[ch] !== undefined && c.n ? spend[ch] / c.n : null;
    return `<tr><td>${dot(ch)}${CH_NAME[ch]}</td>${td(c.n, p.n, 'int', 1)}${td(c.p, p.p, 'int', 1)}${td(c.w, p.w, 'int', 1)}<td>${fmt(c.f)}</td>${td(c.rev, p.rev, 'money', 1)}<td>${fmt(cpd, 'money')}</td></tr>`;
  });
  rows.push(`<tr class="total"><td>Итого</td>${td(tot.n, ptot.n, 'int', 1)}${td(tot.p, ptot.p, 'int', 1)}${td(tot.w, ptot.w, 'int', 1)}<td>${fmt(tot.f)}</td>${td(tot.rev, ptot.rev, 'money', 1)}<td>—</td></tr>`);
  $('#t-deals').innerHTML = head + '<tbody>' + rows.join('') + '</tbody>';
}

function renderStages() {
  // при «Все воронки» одинаковые по названию стадии разных воронок складываются
  const st = S.data.stages || {};
  const groups = new Map();
  let total = 0;
  for (const d of eachDay(S.from, S.to)) {
    for (const x of IDX.dc.get(d) || []) {
      if (!catOk(x) || !adDeal(dealCh(x), S.channel)) continue;
      const name = st[x.sg]?.n || x.sg;
      const key = S.pipeline === 'all' ? name : x.sg;
      let g = groups.get(key);
      if (!g) groups.set(key, g = { name, n: 0, o: st[x.sg]?.o ?? 9999, won: isWon(x), fail: x.st === 'F' });
      g.n++; g.o = Math.min(g.o, st[x.sg]?.o ?? 9999);
      total++;
    }
  }
  const list = [...groups.values()].sort((a, b) => (a.won - b.won) || (a.fail - b.fail) || (a.o - b.o));
  const max = Math.max(1, ...list.map((g) => g.n));
  $('#stages').innerHTML = list.length ? list.map((g) => `
    <div class="bar-row"><span>${esc(g.name)}</span>
      <div class="track"><div class="fill ${g.won ? 'won' : ''}" style="width:${(g.n / max) * 100}%"></div></div>
      <span class="n">${fmt(g.n)} · ${fmt(g.n / total, 'pct')}</span></div>`).join('')
    : '<p class="muted">Нет сделок из рекламы за период</p>';
}

function pipelineStats(from, to) {
  const out = new Map();
  const get = (id) => {
    let o = out.get(id);
    if (!o) out.set(id, o = emptyPl());
    return o;
  };
  if (!from || !to) return out;
  for (const d of eachDay(from, to)) {
    for (const r of IDX.ads.get(d) || []) { const o = get(r.p); o.sp += r.sp; o.cl += r.cl; o.cv += r.cv; }
    for (const x of IDX.dc.get(d) || []) {
      const o = get(String(x.cat));
      o.n++;
      { const c = dealCh(x); if (AD_CH.includes(c)) o[c]++; }
      if (inWork(x)) o.p++;
    }
    for (const x of IDX.dz.get(d) || []) {
      const o = get(String(x.cat));
      if (isWon(x)) {
        o.w++; o.rev += x.am || 0;
        if (AD_CH.includes(dealCh(x))) { o.wAd++; o.revAd += x.am || 0; }
      } else if (x.st === 'F') o.f++;
    }
  }
  for (const o of out.values()) finishPl(o);
  return out;
}
const PL_SUM = ['sp', 'cl', 'cv', 'n', ...AD_CH, 'p', 'w', 'f', 'rev', 'wAd', 'revAd'];
const emptyPl = () => Object.fromEntries(PL_SUM.map((k) => [k, 0]));
function finishPl(o) {
  const div = (x, y) => (y ? x / y : null);
  o.cnv = div(o.w, o.n); o.avg = div(o.rev, o.w); o.cpa = div(o.sp, o.cv);
  o.cpd = div(o.sp, AD_CH.reduce((s, ch) => s + o[ch], 0)); o.drr = div(o.sp, o.revAd);
  return o;
}
function renderPipelines(cf, ct, hasCmp) {
  const card = $('#pipelines-card');
  if (PIPELINES.length < 2) { card.hidden = true; return; }
  card.hidden = false;
  const cur = pipelineStats(S.from, S.to), prev = hasCmp ? pipelineStats(cf, ct) : new Map();
  const cols = [
    ['sp', 'Расход', 'money', 0], ['cv', 'Конверсии', 'dec', 1], ['cpa', 'Стоимость конверсии', 'money', -1],
    ['n', 'Новые сделки', 'int', 1], ...CHS.map((ch) => [ch, CH_FROM[ch], 'int', 1]),
    ['cpd', 'Стоимость сделки из рекламы', 'money', -1], ['w', 'Успешные', 'int', 1], ['f', 'Проваленные', 'int', -1],
    ['rev', 'Выручка', 'money', 1], ['avg', 'Средний чек', 'money', 1], ['cnv', 'Конверсия в продажу', 'pct', 1],
    ['drr', 'ДРР', 'pct', -1],
  ];
  const keyFor = (dir) => (dir > 0 ? 'dl' : dir < 0 ? 'cpd' : 'sp');
  const td = (c, p, [k, , type, dir]) => `<td>${fmt(c[k], type)}${hasCmp ? `<span class="sub">${deltaHtml(c[k], p[k], keyFor(dir))}</span>` : ''}</td>`;
  const empty = finishPl(emptyPl());
  const head = `<thead><tr><th>Воронка</th>${cols.map((c) => `<th>${c[1]}</th>`).join('')}</tr></thead>`;
  const tot = emptyPl(), ptot = emptyPl();
  const ids = PIPELINES.map(([id]) => id);
  for (const id of [...cur.keys(), ...prev.keys()]) if (!ids.includes(id)) ids.push(id);
  const rows = ids.map((id) => {
    const c = cur.get(id) || empty, p = prev.get(id) || empty;
    for (const k of PL_SUM) { tot[k] += c[k]; ptot[k] += p[k]; }
    const real = PIPELINES.some(([k]) => k === id);
    const attrs = real ? `data-pl="${esc(id)}" class="${S.pipeline === id ? 'selected' : ''}" title="Показать только эту воронку"`
      : 'title="Кампании, которые не подошли ни под одно правило pipeline_rules в config.json"';
    return `<tr ${attrs}><td>${esc(pipelineName(id))}</td>${cols.map((col) => td(c, p, col)).join('')}</tr>`;
  });
  finishPl(tot); finishPl(ptot);
  rows.push(`<tr class="total"><td>Итого</td>${cols.map((col) => td(tot, ptot, col)).join('')}</tr>`);
  $('#t-pipelines').innerHTML = head + '<tbody>' + rows.join('') + '</tbody>';
}

/* ------------------------------------------------------------------ сайт и путь к сделке */
const SITE_KEYS = new Set([...Object.keys(SITE_GROUPS), 'scr', 'dmp', 'dmw', 'dmr']);
const ymd = (s) => s.replace(/-/g, '');
const fmtMinute = (m) => (m && m.length >= 12 ? `${+m.slice(6, 8)} ${MONTHS[+m.slice(4, 6) - 1]} ${m.slice(8, 10)}:${m.slice(10, 12)}` : '—');

function siteMetricsFor(from, to, channel = S.channel, pl = S.pipeline) {
  const a = { ss: 0, es: 0, wa: 0, call: 0, form: 0, pay: 0, dm: 0, dwa: 0, dmw: 0, dmr: 0, hasHr: false };
  if (from && to && from <= to) for (const d of eachDay(from, to)) {
    for (const r of IDX.gaHr.get(d) || []) { a.hasHr = true; if (chMatch(r.ch, channel)) { a.ss += r.ss; a.es += r.es || 0; } }
    for (const r of IDX.gaEv.get(d) || []) if (r.g && chMatch(r.ch, channel)) a[r.g] += r.n;
    for (const x of IDX.dc.get(d) || []) {
      if (!catOk(x, pl)) continue;
      if (isWaDeal(x)) a.dwa++;
      if (x.at && chMatch(x.at.ch, channel)) { a.dm++; if (isWon(x)) { a.dmw++; a.dmr += x.am || 0; } }
    }
  }
  if (!a.hasHr) a.ss = null;
  a.scr = a.ss ? (a.wa + a.call + a.form) / a.ss : null;
  a.dmp = channel === 'all' && a.dwa ? a.dm / a.dwa : null;
  return a;
}

function renderSiteKpis(cur, prev) {
  $('#kpi-site').innerHTML = SITE_KPI.filter((k) => k !== 'dmp' || S.channel === 'all').map((k) => {
    const m = METRICS[k];
    const cmp = prev ? `<div class="k-cmp">${deltaHtml(cur[k], prev[k], k)}<span>было ${fmt(prev[k], m.type)}</span></div>` : '';
    const site = SITE_GROUPS[k] ? ` data-site="${k}"` : '';
    const on = SITE_GROUPS[k] && S.siteEv === k ? 'on' : '';
    return `<button class="kpi ${on}"${site} title="${SITE_GROUPS[k] ? 'Показать на графике' : ''}"><div class="k-name">${m.name}</div><div class="k-val">${fmt(cur[k], m.type)}</div>${cmp}</button>`;
  }).join('');
}

/** Детализация графика: минуты — до 2 дней, часы — до 31 дня; для сессий минут нет. */
function effectiveSiteGran(days) {
  let g = S.siteGran;
  if (g === 'minute' && (days > 2 || S.siteEv === 'ss')) g = 'hour';
  if (g === 'hour' && days > 31) g = 'day';
  return g;
}
function siteAxis(from, to, gran) {
  const keys = [];
  if (gran === 'week') { for (let d = weekStart(from); d <= to; d = addDays(d, 7)) keys.push(ymd(d)); return keys; }
  for (const d of eachDay(from, to)) {
    const b = ymd(d);
    if (gran === 'day') { keys.push(b); continue; }
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      if (gran === 'hour') keys.push(b + hh);
      else for (let mi = 0; mi < 60; mi++) keys.push(b + hh + String(mi).padStart(2, '0'));
    }
  }
  return keys;
}
function siteKey(m, gran) {
  if (gran === 'minute') return m.slice(0, 12);
  if (gran === 'hour') return m.slice(0, 10);
  if (gran === 'day') return m.slice(0, 8);
  return ymd(weekStart(`${m.slice(0, 4)}-${m.slice(4, 6)}-${m.slice(6, 8)}`));
}
/** Значения выбранного события по корзинам: Map(ключ → число), по одному каналу или всем. */
function siteSeries(from, to, gran, ev, channel) {
  const out = new Map();
  const add = (k, v) => out.set(k, (out.get(k) || 0) + v);
  for (const d of eachDay(from, to)) {
    if (ev === 'ss') { for (const r of IDX.gaHr.get(d) || []) if (chMatch(r.ch, channel)) add(siteKey(r.h + '00', gran), r.ss); }
    else if (ev === 'dm') { for (const x of IDX.dc.get(d) || []) if (x.at && catOk(x) && chMatch(x.at.ch, channel) && x.tm) add(siteKey(x.tm, gran), 1); }
    else for (const r of IDX.gaEv.get(d) || []) if (r.g === ev && chMatch(r.ch, channel)) add(siteKey(r.m, gran), r.n);
  }
  return out;
}
function siteLabel(k, gran) {
  const d = `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`;
  if (gran === 'minute') return fmtMinute(k);
  if (gran === 'hour') return `${fmtDate(d, false)} ${k.slice(8, 10)}:00`;
  if (gran === 'week') return `нед. с ${fmtDate(d, false)}`;
  return fmtDate(d, false);
}

let siteChart = null;
function renderSiteChart(cf, ct, hasCmp) {
  const ev = S.siteEv, days = daysBetween(S.from, S.to);
  const gran = effectiveSiteGran(days);
  $$('#site-gran button').forEach((b) => b.classList.toggle('on', b.dataset.g === gran));
  $('#site-event').value = ev;
  $('#site-chart-title').textContent = `Динамика: ${SITE_GROUPS[ev].name}`;
  $('#site-gran-note').textContent = gran !== S.siteGran
    ? `Детализация «${{ minute: 'минуты', hour: 'часы' }[S.siteGran] || S.siteGran}» доступна для периода до ${S.siteGran === 'minute' ? '2 дней' : '31 дня'}${S.siteGran === 'minute' && ev === 'ss' ? ' (сессии — только по часам)' : ''}.` : '';
  const keys = siteAxis(S.from, S.to, gran);
  const datasets = [], legend = [];
  const line = (label, color, data, dash) => ({ label, data, borderColor: color, backgroundColor: color, borderWidth: gran === 'minute' ? 1.5 : 2,
    borderDash: dash ? [5, 4] : [], pointRadius: keys.length === 1 ? 4 : 0, pointHoverRadius: 4, pointHitRadius: 8, tension: gran === 'minute' ? 0 : 0.25, spanGaps: true });
  if (!hasCmp && S.channel === 'all') {
    for (const ch of [...CHS, 'other']) {
      const ser = siteSeries(S.from, S.to, gran, ev, ch), col = css(CH_COLOR[ch]);
      datasets.push(line(CH_NAME[ch], col, keys.map((k) => ser.get(k) || 0)));
      legend.push(`<span><i style="border-color:${col}"></i>${CH_NAME[ch]}</span>`);
    }
  } else {
    const col = css('--accent'), ser = siteSeries(S.from, S.to, gran, ev, S.channel);
    datasets.push(line(fmtRange(S.from, S.to), col, keys.map((k) => ser.get(k) || 0)));
    legend.push(`<span><i style="border-color:${col}"></i>${fmtRange(S.from, S.to)}</span>`);
    if (hasCmp) {
      const pk = siteAxis(cf, ct, gran), ps = siteSeries(cf, ct, gran, ev, S.channel), cc = css('--s-compare');
      datasets.push(line(`Сравнение: ${fmtRange(cf, ct)}`, cc, keys.map((_, i) => (pk[i] ? ps.get(pk[i]) || 0 : null)), true));
      legend.push(`<span><i class="dash" style="border-color:${cc}"></i>${fmtRange(cf, ct)} (сравнение)</span>`);
    }
  }
  $('#site-legend').innerHTML = legend.join('');
  const grid = css('--grid'), muted = css('--muted'), text = css('--text'), surface = css('--surface'), border = css('--axis');
  if (siteChart) siteChart.destroy();
  if (gran === 'minute') for (const ds of datasets) { ds.borderWidth = 0; ds.barPercentage = 1; ds.categoryPercentage = 1; }
  siteChart = new Chart($('#site-chart'), {
    type: gran === 'minute' ? 'bar' : 'line',
    data: { labels: keys.map((k) => siteLabel(k, gran)), datasets },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { backgroundColor: surface, titleColor: text, bodyColor: text, borderColor: border, borderWidth: 1, padding: 10, boxPadding: 4, usePointStyle: true,
          callbacks: { label: (it) => ` ${it.dataset.label.split(':')[0]}: ${fmt(it.raw, 'int')}` } },
      },
      scales: {
        x: { grid: { display: false }, border: { color: border }, ticks: { color: muted, maxRotation: 0, autoSkipPadding: 16 } },
        y: { beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: { color: muted, maxTicksLimit: 6, precision: 0 } },
      },
    },
  });
}

function renderHeatmap() {
  const ev = S.siteEv;
  $('#heat-title').textContent = `${SITE_GROUPS[ev].name}: по дням недели и часам`;
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const put = (m, v) => {
    const wd = (new Date(Date.UTC(+m.slice(0, 4), +m.slice(4, 6) - 1, +m.slice(6, 8))).getUTCDay() + 6) % 7;
    grid[wd][+m.slice(8, 10)] += v;
  };
  for (const d of eachDay(S.from, S.to)) {
    if (ev === 'ss') { for (const r of IDX.gaHr.get(d) || []) if (chMatch(r.ch, S.channel)) put(r.h, r.ss); }
    else if (ev === 'dm') { for (const x of IDX.dc.get(d) || []) if (x.at && x.tm && catOk(x) && chMatch(x.at.ch, S.channel)) put(x.tm, 1); }
    else for (const r of IDX.gaEv.get(d) || []) if (r.g === ev && chMatch(r.ch, S.channel)) put(r.m, r.n);
  }
  const max = Math.max(0, ...grid.flat());
  const dows = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const head = `<thead><tr><th></th>${Array.from({ length: 24 }, (_, h) => `<th>${h}</th>`).join('')}</tr></thead>`;
  const body = grid.map((row, i) => `<tr><th class="dow">${dows[i]}</th>${row.map((v, h) => {
    const p = max ? Math.round(6 + 94 * (v / max)) : 0;
    const bg = v ? `background:color-mix(in srgb, var(--accent) ${p}%, transparent)` : '';
    return `<td class="${p > 55 ? 'hot' : ''}" style="${bg}" title="${dows[i]}, ${h}:00–${h}:59 — ${fmt(v)}">${v ? fmt(v) : ''}</td>`;
  }).join('')}</tr>`).join('');
  $('#heat').innerHTML = max ? head + `<tbody>${body}</tbody>` : '<tbody><tr><td class="muted" style="text-align:left;padding:8px">Нет данных за период</td></tr></tbody>';
}

function sourceStats(from, to) {
  const m = new Map();
  if (!from || !to) return m;
  const key = (s, md, c) => (S.srcGroup === 'smc' ? `${s || '(direct)'} / ${md || '(none)'} / ${c || '(not set)'}` : `${s || '(direct)'} / ${md || '(none)'}`);
  const get = (s, md, c) => {
    const k = key(s, md, c);
    let o = m.get(k);
    if (!o) m.set(k, o = { k, ch: siteChannel(s, md), ss: 0, wa: 0, call: 0, form: 0, pay: 0, dm: 0, dmw: 0, dmr: 0 });
    return o;
  };
  for (const d of eachDay(from, to)) {
    for (const r of IDX.gaHr.get(d) || []) if (chMatch(r.ch, S.channel)) get(r.s, r.md, r.c).ss += r.ss;
    for (const r of IDX.gaEv.get(d) || []) if (r.g && chMatch(r.ch, S.channel)) get(r.s, r.md, r.c)[r.g] += r.n;
    for (const x of IDX.dc.get(d) || []) {
      if (!x.at || !catOk(x) || !chMatch(x.at.ch, S.channel)) continue;
      const o = get(x.at.src, x.at.med, x.at.camp);
      o.dm++; if (isWon(x)) { o.dmw++; o.dmr += x.am || 0; }
    }
  }
  for (const o of m.values()) o.scr = o.ss ? (o.wa + o.call + o.form) / o.ss : null;
  return m;
}
function sortedRows(list, st, textKey) {
  const { key, dir } = st;
  return list.sort((a, b) => {
    if (key === textKey) return String(a[key]).localeCompare(String(b[key]), 'ru') * dir;
    const va = ok(a[key]) ? a[key] : -Infinity, vb = ok(b[key]) ? b[key] : -Infinity;
    return (va - vb) * dir;
  });
}
function thSort(st, k, n) { return `<th data-sort="${k}" class="${st.key === k ? 'sorted' + (st.dir > 0 ? ' asc' : '') : ''}">${n}</th>`; }

function renderSources(cf, ct, hasCmp) {
  $$('#src-group button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.srcGroup));
  const cur = sourceStats(S.from, S.to), prev = hasCmp ? sourceStats(cf, ct) : new Map();
  const cols = [['ss', 'Сессии', 'int'], ['wa', 'WhatsApp', 'int'], ['call', 'Телефон', 'int'], ['form', 'Формы', 'int'], ['pay', 'Оплаты', 'int'],
    ['scr', 'Конверсия сайта', 'pct'], ['dm', 'Сделки', 'int'], ['dmw', 'Успешные', 'int'], ['dmr', 'Выручка', 'money']];
  const head = `<thead><tr>${thSort(S.sortSrc, 'k', 'Источник / канал' + (S.srcGroup === 'smc' ? ' / кампания' : ''))}${cols.map(([k, n]) => thSort(S.sortSrc, k, n)).join('')}</tr></thead>`;
  const rows = sortedRows([...cur.values()], S.sortSrc, 'k').slice(0, 60).map((o) => {
    const p = prev.get(o.k) || {};
    return `<tr><td class="name" title="${esc(o.k)}">${dot(o.ch)}${esc(o.k)}</td>${cols.map(([k, , t]) =>
      `<td>${fmt(o[k], t)}${hasCmp && ['ss', 'wa', 'dm'].includes(k) ? `<span class="sub">${deltaHtml(o[k], p[k], k)}</span>` : ''}</td>`).join('')}</tr>`;
  }).join('') || `<tr><td colspan="${cols.length + 1}" class="muted">Нет данных за период</td></tr>`;
  $('#t-sources').innerHTML = head + '<tbody>' + rows + '</tbody>';
}

function metaAdStats(from, to) {
  const m = new Map();
  if (!from || !to || (S.channel !== 'all' && S.channel !== 'meta')) return m;
  const get = (aid, meta) => {
    let o = m.get(aid);
    if (!o) m.set(aid, o = { aid, ad: meta?.ad || (aid === '_none' ? 'Meta без объявления' : `Объявление ${aid}`), c: meta?.c || '', a: meta?.a || '', sp: 0, im: 0, cl: 0, cv: 0, dm: 0, dmw: 0, dmr: 0 });
    return o;
  };
  for (const d of eachDay(from, to)) {
    for (const r of IDX.ads.get(d) || []) {
      if (r.s !== 'meta' || !r.aid || !adOk(r, 'meta')) continue;
      const o = get(r.aid, r);
      o.sp += r.sp; o.im += r.im; o.cl += r.cl; o.cv += r.cv;
    }
    for (const x of IDX.dc.get(d) || []) {
      if (!x.at || x.at.ch !== 'meta' || !catOk(x)) continue;
      const aid = x.at.ad && IDX.adName.has(x.at.ad) ? x.at.ad : '_none';
      const o = get(aid, IDX.adName.get(aid));
      o.dm++; if (isWon(x)) { o.dmw++; o.dmr += x.am || 0; }
    }
  }
  for (const o of m.values()) { o.cpa = o.cv ? o.sp / o.cv : null; o.cpd = o.dm ? o.sp / o.dm : null; o.cpw = o.dmw ? o.sp / o.dmw : null; }
  return m;
}
function renderMetaAds() {
  const cols = [['sp', 'Расход', 'money'], ['im', 'Показы', 'int'], ['cl', 'Клики', 'int'], ['cv', 'Конверсии', 'dec'], ['cpa', 'Стоимость конверсии', 'money'],
    ['dm', 'Сделки', 'int'], ['cpd', 'Стоимость сделки', 'money'], ['dmw', 'Успешные', 'int'], ['dmr', 'Выручка', 'money']];
  const list = sortedRows([...metaAdStats(S.from, S.to).values()], S.sortAds, 'ad');
  const head = `<thead><tr>${thSort(S.sortAds, 'ad', 'Объявление')}${cols.map(([k, n]) => thSort(S.sortAds, k, n)).join('')}</tr></thead>`;
  const rows = list.map((o) => `<tr><td class="name" title="${esc(o.c + ' / ' + o.a)}">${esc(o.ad)}${o.c ? `<span class="sub muted">${esc(o.c)}${o.a ? ' · ' + esc(o.a) : ''}</span>` : ''}</td>${cols.map(([k, , t]) => `<td>${fmt(o[k], t)}</td>`).join('')}</tr>`).join('')
    || `<tr><td colspan="${cols.length + 1}" class="muted">${S.channel !== 'all' && S.channel !== 'meta' ? `Выбран канал ${CH_NAME[S.channel]}` : 'Нет данных по объявлениям Meta за период'}</td></tr>`;
  $('#t-meta-ads').innerHTML = head + '<tbody>' + rows + '</tbody>';
}

function renderJourneys() {
  const q = S.jSearch.trim().toLowerCase();
  const st = S.data.stages || {};
  const crm = S.data.crm_url || '';
  const list = [];
  for (const d of eachDay(S.from, S.to)) for (const x of IDX.dc.get(d) || []) {
    if (!x.at || !catOk(x) || !chMatch(x.at.ch, S.channel)) continue;
    const ad = IDX.adName.get(x.at.ad)?.ad || x.at.adn || x.at.ad || '';
    const row = { x, ad };
    if (q && ![x.id, x.at.src, x.at.med, x.at.camp, ad, x.at.lp].join(' ').toLowerCase().includes(q)) continue;
    list.push(row);
  }
  list.sort((a, b) => String(b.x.tm || '').localeCompare(String(a.x.tm || '')));
  const total = list.length;
  const head = '<thead><tr><th>Действие на сайте</th><th>Событие</th><th>Источник / канал</th><th>Кампания</th><th>Объявление</th><th>Страница входа</th><th>Сделка</th><th>Создана</th><th>Воронка</th><th>Стадия</th><th>Сумма</th><th>Как найдено</th></tr></thead>';
  const rows = list.slice(0, 150).map(({ x, ad }) => {
    const at = x.at;
    const link = crm ? `<a class="deal-link" href="${esc(crm)}/crm/deal/details/${x.id}/" target="_blank" rel="noopener">№${x.id}</a>` : `№${x.id}`;
    return `<tr><td>${at.via === 'code' || at.via === 'time' ? fmtMinute(at.t) : '—'}</td><td>${esc(EV_NAME[at.ev] || (at.med === 'ctwa' ? 'WhatsApp из рекламы' : 'WhatsApp'))}</td>
      <td>${dot(at.ch)}${esc((at.src || '—') + ' / ' + (at.med || '—'))}</td><td class="wrap">${esc(at.camp || '—')}</td><td class="wrap">${esc(ad || '—')}</td>
      <td class="wrap">${esc(at.lp || '—')}</td><td>${link}</td><td>${fmtMinute(x.tm)}</td><td>${esc(pipelineName(x.cat))}</td>
      <td>${esc(st[x.sg]?.n || x.sg || '')}</td><td>${isWon(x) ? fmt(x.am, 'money') : '—'}</td><td><span class="via ${at.via === 'code' ? 'code' : ''}">${VIA_NAME[at.via] || at.via}</span></td></tr>`;
  }).join('') || '<tr><td colspan="12" class="muted">Нет сопоставленных сделок за период</td></tr>';
  $('#t-journeys').innerHTML = head + '<tbody>' + rows + '</tbody>';
  $('#journey-note').textContent = total > 150 ? `Показаны 150 последних из ${fmt(total)}. Уточните период или поиск.` : '';
}

function renderSite(cf, ct, hasCmp) {
  const hasGa = (S.data.ga_ev || []).length || (S.data.ga_hr || []).length;
  const hasAt = S.data.deals.some((d) => d.at);
  $('#site-section').hidden = !hasGa && !hasAt;
  if ($('#site-section').hidden) return;
  const cur = siteMetricsFor(S.from, S.to), prev = hasCmp ? siteMetricsFor(cf, ct) : null;
  $('#site-note').textContent = (hasGa ? 'Сессии и события — GA4 «RentaCars new». ' : 'Данные GA4 ещё не загружены — показаны только сделки, сопоставленные по коду, промокоду и ссылке fb.me. ')
    + (S.pipeline !== 'all' ? 'Фильтр воронки применяется к сделкам; события сайта показаны по всем воронкам.' : '');
  renderSiteKpis(cur, prev);
  renderSiteChart(cf, ct, hasCmp);
  renderHeatmap();
  renderSources(cf, ct, hasCmp);
  renderMetaAds();
  renderJourneys();
}

function daysRows() {
  const out = [];
  for (const d of eachDay(S.from, S.to)) out.push([d, metricsFor(d, d)]);
  return out.reverse();
}
const DAY_COLS = ['sp', 'im', 'cl', 'ctr', 'cpc', 'cv', 'cr', 'cpa', 'dl', 'dw', 'rev'];
function renderDays() {
  const head = `<thead><tr><th>Дата</th>${DAY_COLS.map((k) => `<th>${METRICS[k].name}</th>`).join('')}</tr></thead>`;
  const rows = daysRows();
  const wd = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const body = rows.map(([d, m]) => `<tr><td>${fmtDate(d)} <span class="muted small">${wd[new Date(toMs(d)).getUTCDay()]}</span></td>${DAY_COLS.map((k) => `<td>${fmt(m[k], METRICS[k].type)}</td>`).join('')}</tr>`).join('');
  $('#t-days').innerHTML = head + '<tbody>' + body + '</tbody>';
}

function exportCsv() {
  const rows = daysRows().reverse();
  const num = (v) => (ok(v) ? String(Math.round(v * 10000) / 10000).replace('.', ',') : '');
  const lines = [['Дата', ...DAY_COLS.map((k) => METRICS[k].name)].join(';')];
  for (const [d, m] of rows) lines.push([d, ...DAY_COLS.map((k) => num(m[k]))].join(';'));
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rentacars_${S.channel}_${S.from}_${S.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ------------------------------------------------------------------ загрузка */
async function decryptBlob(blob, password) {
  const b = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b(blob.salt), iterations: blob.iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b(blob.iv) }, key, b(blob.ct));
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

let encBlob = null;
async function fetchJson(url) {
  const r = await fetch(url + '?t=' + Date.now(), { cache: 'no-store' });
  return r.ok ? r.json() : null;
}

function showLock(msg) {
  $('#app').hidden = true;
  $('#lock').hidden = false;
  $('#lock-error').hidden = !msg;
  $('#lock-error').textContent = msg || '';
  if (!encBlob) {
    $('#lock-form > p.muted').textContent = 'Дашборд рекламы и продаж.';
    $('#lock-pass').hidden = true;
    $('#lock-form .check').hidden = true;
    $('#lock-form button[type=submit]').hidden = true;
  }
  setTimeout(() => $('#lock-pass').focus(), 0);
}

function start(data, demo = false) {
  S.data = data; S.demo = demo;
  CUR = data.base_currency || 'USD';
  IDX = buildIndex(data);
  $('#lock').hidden = true;
  $('#app').hidden = false;
  $('#demo-badge').hidden = !demo;
  $('#btn-logout').hidden = demo || !encBlob;
  const upd = data.generated_at ? new Date(data.generated_at) : null;
  $('#updated').textContent = demo ? 'Сгенерированные данные для примера'
    : `Обновлено: ${upd ? upd.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }) : '—'} · данные с ${fmtDate(IDX.min)}`;
  const succ = (data.success_stages || []).map((s) => `«${s}»`).join(', ');
  document.querySelectorAll('[data-succ]').forEach((el) => {
    el.textContent = succ ? `сделки на стадиях ${succ} и закрытые успешно — в день первого перехода на эти стадии`
      : 'сделки, закрытые успешно в периоде';
  });
  const errs = data.errors || [];
  $('#errors').hidden = !errs.length;
  $('#errors').textContent = errs.length ? 'При последнем обновлении были ошибки: ' + errs.join('; ') : '';
  $('#chart-metric').innerHTML = Object.entries(METRICS).filter(([k]) => !SITE_KEYS.has(k)).map(([k, m]) => `<option value="${k}">${m.name}</option>`).join('');
  $('#site-event').innerHTML = Object.entries(SITE_GROUPS).map(([k, g]) => `<option value="${k}">${g.name}</option>`).join('');
  // рекламные каналы: те, по которым есть расходы или сделки (в CRM или по сайту)
  const seen = new Set(data.ads.map((r) => r.s));
  for (const x of data.deals) { seen.add(x.ch); if (x.at) seen.add(x.at.ch); }
  CHS = AD_CH.filter((ch) => seen.has(ch));
  for (const o of $('#channel').options) if (AD_CH.includes(o.value)) o.hidden = !CHS.includes(o.value);
  // воронки: из справочника + все, что встречаются в сделках
  const cats = { ...(data.categories || {}) };
  for (const d of data.deals) if (d.cat !== undefined && !(String(d.cat) in cats)) cats[String(d.cat)] = `Воронка ${d.cat}`;
  PIPELINES = Object.entries(cats).sort((a, b) => a[1].localeCompare(b[1], 'ru'));
  $('#pipeline').innerHTML = '<option value="all">Все воронки</option>' + PIPELINES.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
  $('#pipeline-group').hidden = PIPELINES.length < 2;
  readHash();
  render();
}

async function boot() {
  bindUi();
  if (new URLSearchParams(location.hash.slice(1)).get('demo') === '1' || new URLSearchParams(location.search).get('demo') === '1') {
    return start(demoData(), true);
  }
  try { encBlob = await fetchJson('data/data.enc.json'); } catch { encBlob = null; }
  if (encBlob) {
    const saved = (() => { try { return localStorage.getItem(PW_KEY); } catch { return null; } })();
    if (saved) {
      try { return start(await decryptBlob(encBlob, saved)); } catch { try { localStorage.removeItem(PW_KEY); } catch {} }
    }
    return showLock();
  }
  let plain = null;
  try { plain = await fetchJson('data/data.json'); } catch { plain = null; }
  if (plain) return start(plain);
  showLock('Данные ещё не собраны: запустите GitHub Action «Обновление дашборда».');
}

function bindUi() {
  $('#lock-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#lock-pass').value;
    const btn = $('#lock-form button[type=submit]');
    btn.disabled = true; btn.textContent = 'Проверяю…';
    try {
      const data = await decryptBlob(encBlob, pw);
      if ($('#lock-remember').checked) { try { localStorage.setItem(PW_KEY, pw); } catch {} }
      start(data);
    } catch {
      $('#lock-error').hidden = false; $('#lock-error').textContent = 'Неверный пароль';
    } finally { btn.disabled = false; btn.textContent = 'Открыть'; }
  });
  $('#lock-demo').addEventListener('click', () => { location.hash = 'demo=1'; start(demoData(), true); });
  $('#btn-logout').addEventListener('click', () => { try { localStorage.removeItem(PW_KEY); } catch {} location.hash = ''; location.reload(); });
  $('#btn-csv').addEventListener('click', exportCsv);

  $('#presets').addEventListener('click', (e) => {
    const p = e.target.closest('button')?.dataset.p; if (!p) return;
    applyPreset(p); render();
  });
  const onDate = () => { S.from = $('#from').value || S.from; S.to = $('#to').value || S.to; S.preset = null; render(); };
  $('#from').addEventListener('change', onDate);
  $('#to').addEventListener('change', onDate);
  $('#cmp-mode').addEventListener('change', (e) => {
    const was = compareRange();
    S.cmp = e.target.value;
    if (S.cmp === 'custom') { S.cmpFrom = was[0] || addDays(S.from, -daysBetween(S.from, S.to)); S.cmpTo = was[1] || addDays(S.from, -1); }
    render();
  });
  const onCmpDate = () => { S.cmpFrom = $('#cmp-from').value; S.cmpTo = $('#cmp-to').value; if (S.cmpFrom > S.cmpTo) [S.cmpFrom, S.cmpTo] = [S.cmpTo, S.cmpFrom]; render(); };
  $('#cmp-from').addEventListener('change', onCmpDate);
  $('#cmp-to').addEventListener('change', onCmpDate);
  $('#channel').addEventListener('change', (e) => { S.channel = e.target.value; render(); });
  $('#pipeline').addEventListener('change', (e) => { S.pipeline = e.target.value; render(); });
  $('#chart-metric').addEventListener('change', (e) => { S.metric = e.target.value; render(); });
  $('#gran').addEventListener('click', (e) => { const g = e.target.closest('button')?.dataset.g; if (g) { S.gran = g; render(); } });
  $('#attr').addEventListener('change', (e) => { S.attr = e.target.value; render(); });
  $('#site-event').addEventListener('change', (e) => { S.siteEv = e.target.value; render(); });
  $('#site-gran').addEventListener('click', (e) => { const g = e.target.closest('button')?.dataset.g; if (g) { S.siteGran = g; render(); } });
  $('#src-group').addEventListener('click', (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { S.srcGroup = v; render(); } });
  $('#journey-search').addEventListener('input', (e) => { S.jSearch = e.target.value; if (S.data) renderJourneys(); });
  document.addEventListener('click', (e) => {
    const kpi = e.target.closest('.kpi');
    if (kpi?.dataset.site) {
      S.siteEv = kpi.dataset.site; render(); $('#site-chart').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (kpi?.dataset.k) {
      S.metric = kpi.dataset.k; render(); $('#chart').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    for (const [sel, st] of [['#t-sources', 'sortSrc'], ['#t-meta-ads', 'sortAds']]) {
      const h = e.target.closest(`${sel} th[data-sort]`);
      if (h) { const key = h.dataset.sort; S[st] = S[st].key === key ? { key, dir: -S[st].dir } : { key, dir: key === 'k' || key === 'ad' ? 1 : -1 }; render(); }
    }
    const pl = e.target.closest('#t-pipelines tr[data-pl]')?.dataset.pl;
    if (pl) { S.pipeline = S.pipeline === pl ? 'all' : pl; render(); }
    const th = e.target.closest('#t-campaigns th[data-sort]');
    if (th) {
      const key = th.dataset.sort;
      S.sort = S.sort.key === key ? { key, dir: -S.sort.dir } : { key, dir: key === 'c' ? 1 : -1 };
      render();
    }
  });
  $('#camp-search').addEventListener('input', (e) => { S.search = e.target.value; if (S.data) render(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => S.data && render());
}

/* ------------------------------------------------------------------ демо-данные */
function demoData() {
  let seed = 20261129;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const camps = {
    meta: [['Высокоранговая Индия', 4.5, 0.013, 0.13, 0.12, 'Высокоранговая индия Видео'], ['Локалы', 8.8, 0.016, 0.07, 0.18, 'Акция статика'], ['Локалы', 4.1, 0.015, 0.06, 0.19, 'Акция статика — Астана'], ['Высокоранговый БВ', 0.85, 0.023, 0.14, 0.12, 'Высокоранговый БВ видео'], ['Высокоранговая ЮВА', 0.83, 0.022, 0.12, 0.12, 'Высокоранговая ЮВА']],
    google: [['almaty_google_search_keywords_1', 51, 0.17, 0.096, 0.67], ['П Almaty En', 28, 0.153, 0.056, 0.63], ['shymkent_google_search_keywords_new', 13, 0.243, 0.084, 0.4], ['astana_google_search_keywords_new', 21, 0.198, 0.089, 0.54], ['П Alma Rent EN', 11.8, 0.164, 0.22, 2.1]],
    yandex: [['almaty_yandex_search_keyword', 6, 0.06, 0.1, 0.2], ['astana_yandex_search_keywords', 4, 0.05, 0.1, 0.3], ['cis_yandex_search_keywords', 7, 0.07, 0.08, 0.15], ['shymkent_yandex_epk_keywords', 3, 0.05, 0.1, 0.3]],
  };
  const stages = {
    NEW: { n: 'Новая заявка', o: 10 }, PREPARATION: { n: 'Подбор авто', o: 20 }, PREPAYMENT_INVOICE: { n: 'Предоплата/Бронь', o: 30, w: 1 },
    EXECUTING: { n: 'Оплата принята/Машина выдана', o: 40, w: 1 }, WON: { n: 'Сделка успешна', o: 50 }, LOSE: { n: 'Отказ', o: 60 },
  };
  const start = '2025-01-01', end = todayStr();
  const ads = [], deals = [];
  let id = 1000;
  for (const d of eachDay(start, end)) {
    const wd = new Date(toMs(d)).getUTCDay();
    const doy = (toMs(d) - toMs(d.slice(0, 4) + '-01-01')) / DAY;
    const season = 1 + 0.35 * Math.sin(((doy - 80) / 365) * 2 * Math.PI) + (wd === 5 || wd === 6 ? 0.12 : 0);
    const growth = 0.8 + 0.4 * ((toMs(d) - toMs(start)) / (toMs(end) - toMs(start) + 1));
    const recent = (toMs(end) - toMs(d)) / DAY <= 60;
    const minuteOf = () => ymd(d) + String(9 + Math.floor(rnd() * 14)).padStart(2, '0') + String(Math.floor(rnd() * 60)).padStart(2, '0');
    const back = (m, k) => { const t = new Date(Date.UTC(+m.slice(0, 4), +m.slice(4, 6) - 1, +m.slice(6, 8), +m.slice(8, 10), +m.slice(10, 12) - k)); return t.toISOString().replace(/\D/g, '').slice(0, 12); };
    for (const s of ['meta', 'google', 'yandex']) {
      if (s === 'yandex' && d < '2025-09-01') continue; // Яндекс — только из выгрузок за последние месяцы
      for (const [idx, [c, spend, ctr, cr, cpc, adset]] of camps[s].entries()) {
        const aid = s === 'meta' ? `D${idx + 1}` : null;
        const sp = spend * season * growth * (0.7 + rnd() * 0.6);
        const cl = Math.max(0, Math.round(sp / (cpc * (0.8 + rnd() * 0.4))));
        const im = Math.round(cl / (ctr * (0.85 + rnd() * 0.3)));
        let cv = 0;
        for (let i = 0; i < cl; i++) if (rnd() < cr) cv++;
        const row = { d, s, c, sp: Math.round(sp * 100) / 100, im, cl, cv };
        if (adset) row.a = adset;
        if (aid) { row.aid = aid; row.ad = /Локалы/.test(c) ? 'от 13 300' : 'Видео'; }
        if (s === 'meta') {
          const lead = c === 'Локалы' ? 0 : Math.round(cv * 0.95);
          row.x = {}; if (lead) row.x['Лиды'] = lead; if (cv - lead) row.x['Переписки'] = cv - lead;
          if (!Object.keys(row.x).length) delete row.x;
        }
        ads.push(row);
        // часть конверсий превращается в сделки
        for (let i = 0; i < cv; i++) {
          if (rnd() > 0.28) continue;
          const lag = Math.floor(rnd() * 6);
          const r = rnd();
          let st = 'P', sg = ['NEW', 'PREPARATION', 'PREPAYMENT_INVOICE', 'EXECUTING'][Math.floor(rnd() * 4)], dz = null;
          const age = (toMs(end) - toMs(d)) / DAY;
          if (age > 7 || r < 0.5) {
            if (r < 0.42) { st = 'S'; sg = 'WON'; } else if (r < 0.75) { st = 'F'; sg = 'LOSE'; }
            if (st !== 'P') { dz = addDays(d, lag); if (dz > end) { dz = null; st = 'P'; sg = 'PREPARATION'; } }
          }
          const nm = c + ' ' + (adset || '');
          const cat = /shymkent/i.test(nm) ? 3 : /astana|астана/i.test(nm) ? 5 : 2;
          const tm = minuteOf();
          const deal = { id: id++, dc: d, dz, st, sg, am: st === 'S' ? Math.round(180 + rnd() * 900) : 0, ch: s, cat, tm, sid: 'WZdemo' };
          // стадии успеха до закрытия: «Предоплата/Бронь», «Оплата принята/Машина выдана»
          if (st === 'P' && stages[sg].w) { deal.ws = addDays(d, Math.min(lag, 2)) > end ? end : addDays(d, Math.min(lag, 2)); deal.am = Math.round(180 + rnd() * 900); }
          else if (st === 'S' && dz && lag > 1) deal.ws = addDays(d, 1);
          // как сделка нашлась на сайте (только за последние 60 дней — как в реальной загрузке)
          const r2 = rnd();
          if (recent && (s === 'google' || s === 'yandex')) {
            if (r2 < 0.45) deal.at = { via: 'promo', src: s, med: 'cpc', camp: '', ch: s, t: tm };
            else if (r2 < 0.8) deal.at = { via: r2 < 0.65 ? 'code' : 'time', src: s, med: 'cpc', camp: c, ev: 'click_wa', lp: rnd() < 0.5 ? '/' : '/cars/', ch: s, t: back(tm, 1 + Math.floor(rnd() * 3)) };
          } else if (recent && s === 'meta') {
            if (/Локалы/.test(c)) {
              if (r2 < 0.35) deal.at = { via: 'fb_link', src: 'fb', med: 'ctwa', camp: '', ch: 'meta', t: tm };
              else if (r2 < 0.65) deal.at = { via: 'ad_code', src: 'fb', med: 'ctwa', camp: c, ad: aid, ch: 'meta', t: tm };
            } else if (r2 < 0.55) {
              deal.at = { via: 'code', src: rnd() < 0.6 ? 'fb' : 'ig', med: 'paid', camp: c, ad: aid, ev: 'click_wa', lp: '/winter/', ch: 'meta', t: back(tm, 1 + Math.floor(rnd() * 4)) };
            }
          }
          deals.push(deal);
        }
      }
    }
    // сделки из других источников (сайт, сарафан)
    const other = Math.round(rnd() * 4 * season);
    for (let i = 0; i < other; i++) {
      const st = rnd() < 0.45 ? 'S' : 'F';
      const dz = addDays(d, Math.floor(rnd() * 4));
      const tm = minuteOf();
      const deal = { id: id++, dc: d, dz: dz > end ? null : dz, st: dz > end ? 'P' : st, sg: dz > end ? 'NEW' : st === 'S' ? 'WON' : 'LOSE', am: st === 'S' && dz <= end ? Math.round(200 + rnd() * 800) : 0, ch: 'other', cat: rnd() < 0.7 ? 2 : rnd() < 0.5 ? 3 : 5, tm, sid: rnd() < 0.7 ? 'WZdemo' : 'CALL' };
      // в CRM такие сделки «Другие», а по сайту часть из них — реклама Google или Meta
      const r3 = rnd();
      if (recent && r3 < 0.15) deal.at = { via: 'promo', src: 'google', med: 'cpc', camp: '', ch: 'google', t: tm };
      else if (recent && r3 < 0.25) deal.at = { via: 'fb_link', src: 'fb', med: 'ctwa', camp: '', ch: 'meta', t: tm };
      else if (recent && r3 < 0.4) {
        const org = rnd() < 0.6;
        deal.at = { via: 'time', src: org ? 'google' : '(direct)', med: org ? 'organic' : '(none)', camp: '(not set)', ev: 'click_wa', lp: '/', ch: 'other', t: back(tm, 2) };
      }
      deals.push(deal);
    }
  }
  // GA4: сессии по часам (120 дней) и ключевые события по минутам
  const ga_hr = [], ga_ev = [];
  const traffic = [['google', 'cpc', 'almaty_google_search_keywords_1', 7], ['fb', 'paid', 'Горнолыжка', 6], ['ig', 'paid', 'Высокоранговая Индия', 3], ['yandex', 'cpc', 'cis_yandex_search_keywords', 1.5],
    ['google', 'organic', '(organic)', 3], ['(direct)', '(none)', '(direct)', 2.5], ['chatgpt.com', 'ai-assistant', '(referral)', 0.3]];
  const curve = [0.2, 0.1, 0.05, 0.05, 0.05, 0.1, 0.3, 0.6, 0.9, 1.1, 1.3, 1.4, 1.4, 1.3, 1.3, 1.3, 1.3, 1.4, 1.5, 1.6, 1.6, 1.4, 1, 0.5];
  const evRates = [['click_wa', 0.05], ['click_num', 0.012], ['RC Sent Form 2026', 0.006], ['pay_success', 0.002]];
  for (const d of eachDay(addDays(end, -119), end)) {
    const wkend = [0, 6].includes(new Date(toMs(d)).getUTCDay()) ? 1.15 : 1;
    for (let h = 0; h < 24; h++) {
      const hh = ymd(d) + String(h).padStart(2, '0');
      for (const [s, md, c, base] of traffic) {
        const ss = Math.round(base * curve[h] * wkend * (0.6 + rnd() * 0.8));
        if (!ss) continue;
        ga_hr.push({ h: hh, s, md, c, ss, es: Math.round(ss * 0.6) });
        for (const [e, rate] of evRates) {
          let n = 0; for (let i = 0; i < ss; i++) if (rnd() < rate) n++;
          for (let i = 0; i < n; i++) ga_ev.push({ m: hh + String(Math.floor(rnd() * 60)).padStart(2, '0'), e, s, md, c, n: 1, lp: rnd() < 0.5 ? '/' : '/cars/' });
        }
      }
    }
  }
  ga_ev.sort((a, b) => a.m.localeCompare(b.m));
  return {
    version: 1, project: 'Rentacars', base_currency: 'USD', generated_at: new Date().toISOString(),
    sources: { meta: true, google: true, yandex: true }, errors: [], ads, deals, stages, ga_hr, ga_ev, crm_url: '',
    success_stages: ['Предоплата/Бронь', 'Оплата принята/Машина выдана'],
    categories: { 2: 'Отдел продаж Алматы', 3: 'Отдел продаж Шымкент', 5: 'Отдел продаж Астана' },
    pipeline_rules: {
      rules: [
        { match: ['астана', 'astana'], pipeline: 5 },
        { match: ['шымкент', 'shymkent'], pipeline: 3 },
        { match: ['алматы', 'almaty', 'alma'], pipeline: 2 },
      ],
      default: { meta: 2, google: null, yandex: 2 },
    },
  };
}

boot();
