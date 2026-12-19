// Запускается на GitHub: забирает данные у Яндекса и пишет _site/data.json
const { fetchApi, process: filter } = require('./logic.js');
(async () => {
  // sticky_mobile_bottom и sticky_mobile_bottom_wide — один и тот же блок.
  const fix = (s) => s.replace(/\[sticky_mobile_bottom\]/g, '[sticky_mobile_bottom_wide]');
  const totalP = fetch('https://partner.yandex.ru/api/statistics2/get.json?lang=ru&period=today&dimension_field=date|day&field=partner_wo_nds', { headers: { Authorization: 'OAuth ' + process.env.YANDEX_TOKEN }, signal: AbortSignal.timeout(60000) })
    .then((r) => r.json()).then((j) => j.data.points.reduce((a, p) => a + p.measures[0].partner_wo_nds, 0)).catch((e) => console.error('Сумма не получена:', e.message));
  // Android и Windows получают независимые выборки из Яндекса.
  // Android — своя выборка на каждый браузер из настроек приложения (имена — как их отдаёт Яндекс;
  // новый браузер = одна строка здесь + строка в списке браузеров приложения). Windows — Edge.
  const BROWSERS = {
    firefox: { names: ['MobileFirefox', 'Firefox'], re: /Firefox/i },
    chrome: { names: ['ChromeMobile', 'Chrome Mobile', 'Chrome'], re: /Chrome/i },
    samsung: { names: ['Samsung Internet', 'SamsungBrowser'], re: /Samsung/i },
  };
  const keys = Object.keys(BROWSERS);
  const get = (names) => fetchApi(process.env.YANDEX_TOKEN, 'today', 'https://partner.yandex.ru', undefined, names);
  // Firefox — основной: его ошибка валит запуск (старые данные на сайте остаются). Остальные не ломают то, что уже работает.
  const load = (k) => get(BROWSERS[k].names).catch((e) => { if (k === 'firefox') throw e; console.error(`${k}:`, e.message); return []; });
  // Firefox и Edge — параллельно, как раньше; остальные браузеры — по очереди (иначе Яндекс отвечает 429).
  const [rawWindows, ...first] = await Promise.all([get(['Edge', 'Microsoft Edge']), load('firefox')]);
  const rawAll = { firefox: first[0] };
  for (const k of keys.slice(1)) rawAll[k] = await load(k);
  const androidRaw = {}, androidRows = {};
  keys.forEach((k) => {
    androidRaw[k] = rawAll[k].map((r) => ({ ...r, block: fix(r.block) }));
    androidRows[k] = filter(androidRaw[k], BROWSERS[k].re);
  });
  const rows = keys.flatMap((k) => androidRows[k]);
  const windowsRaw = rawWindows.map((r) => ({ ...r, block: fix(r.block) }));
  const windowsRows = filter(windowsRaw, /Edge/i);
  const total = await totalP;
  require('fs').mkdirSync('_site', { recursive: true });
  require('fs').writeFileSync('_site/data.json', JSON.stringify({ updated: new Date().toISOString(), total, rows, windowsRows }));
  const fs = require('fs');
  // Для каждого типа блока формируем отдельную выдачу ссылок по городу.
  // Старые строки games.txt без [типа] считаются fullscreen_mobile для совместимости.
  const normalize = (name) => name.trim().toLowerCase();
  const parseEntry = (value) => {
    const m = value.match(/^(.*?)\s*\[([^\]]+)\]\s*$/);
    const mode = m ? m[2].trim() : 'fullscreen_mobile';
    return { name: normalize(m ? m[1] : value), mode };
  };
  const allowed = new Set(['fullscreen_mobile', 'fullscreen_mobile_landscape', 'sticky_mobile_bottom_wide', 'desktop_rsya_feed', 'fullscreen_desktop']);
  const map = new Map();
  const fallbackMap = new Map();
  fix(fs.existsSync('games.txt') ? fs.readFileSync('games.txt', 'utf8') : '')
    .split(/\r?\n/)
    .map((line) => line.match(/^(\S+)\s+-\s+(.+)$/))
    .filter(Boolean)
    .forEach((m) => {
      const entry = parseEntry(m[2]);
      if (!allowed.has(entry.mode)) {
        console.log(`Неизвестный тип блока в games.txt: ${m[2]}`);
        return;
      }
      if (m[2].match(/\s*\[[^\]]+\]\s*$/)) map.set(`${entry.name}\u0000${entry.mode}`, m[1]);
      else fallbackMap.set(entry.name, m[1]);
    });

  const mk = () => ({ fullscreen_mobile: {}, fullscreen_mobile_landscape: {}, sticky_mobile_bottom_wide: {}, desktop_rsya_feed: {}, fullscreen_desktop: {} });
  // Windows: по данным Edge, отдельно от Android.
  const windowsStageLinks = {
    desktop_rsya_feed: {},
    fullscreen_desktop: {},
  };
  const addMappedRow = (target, r, requireExplicitWindowsType = false, cpmvTarget) => {
    const entry = parseEntry(r.block);
    const hasExplicitType = /\s*\[[^\]]+\]\s*$/.test(String(r.block));
    const add = (mode, url) => {
      if (!url || !target[mode]) return;
      const cityLinks = (target[mode][r.geo] ??= []);
      if (!cityLinks.includes(url)) cityLinks.push(url);
      if (cpmvTarget) { const c = ((cpmvTarget[mode] ??= {})[r.geo] ??= {}); c[url] = Math.max(c[url] || 0, +r.cpmv.toFixed(2)); } // CPMV ссылки — чтобы приложение выбирало самую дорогую
    };
    if (hasExplicitType) {
      const typedUrl = map.get(`${entry.name}\u0000${entry.mode}`);
      add(entry.mode, typedUrl || (requireExplicitWindowsType ? null : fallbackMap.get(entry.name)));
      return;
    }
    // If games.txt explicitly assigns formats, use those assignments even
    // when Yandex returns only the plain block caption without a [type] suffix.
    const typed = [...map.entries()].filter(([key]) => key.startsWith(`${entry.name}\u0000`));
    if (typed.length) {
      typed.forEach(([key, url]) => add(key.slice(entry.name.length + 1), url));
    } else if (!requireExplicitWindowsType) {
      add('fullscreen_mobile', fallbackMap.get(entry.name));
    }
  };
  // All raw rows define the complete per-format bypass list; filtered rows
  // define only the checked/selected list for the full-work phase.
  // То же — отдельно для каждого браузера. stageCpmv — CPMV ссылок, чтобы приложение выбирало самую дорогую.
  const android = {};
  keys.forEach((k) => {
    const o = (android[k] = { stageLinks: mk(), stageAllLinks: mk(), stageCpmv: {} });
    androidRaw[k].forEach((r) => addMappedRow(o.stageAllLinks, r));
    androidRows[k].forEach((r) => addMappedRow(o.stageLinks, r, false, o.stageCpmv));
  });
  // Для Windows допускаются только явные типизированные строки games.txt.
  // Общие/старые Android-записи не могут случайно попасть в Windows-выдачу.
  const windowsStageCpmv = {};
  windowsRows.forEach((r) => addMappedRow(windowsStageLinks, r, true, windowsStageCpmv));
  // На верхнем уровне — Firefox (так читают старые клиенты; `links` — только fullscreen_mobile), остальные браузеры — в byBrowser.
  const { firefox, ...byBrowser } = android;
  fs.writeFileSync('_site/links.json', JSON.stringify({ updated: new Date().toISOString(), minCpmv: 500, links: firefox.stageLinks.fullscreen_mobile, ...firefox, byBrowser, windowsStageLinks, windowsStageCpmv }));
  const names = [...new Set(rows.map((r) => r.block))];
  const miss = names.filter((n) => { const e = parseEntry(n); return !map.has(`${e.name}\u0000${e.mode}`) && !fallbackMap.has(e.name) && ![...map.keys()].some((key) => key.startsWith(`${e.name}\u0000`)); });
  if (miss.length) console.log('Нет ссылки в games.txt:', miss.join(', '));
  keys.forEach((k) => {
    console.log(`Строк Android (${k}): ${androidRaw[k].length}, после фильтра: ${androidRows[k].length}`);
    if (!androidRows[k].length && androidRaw[k].length) console.log(`Пример строки Android (${k}):`, JSON.stringify(androidRaw[k][0]));
  });
  console.log(`Строк Windows (Edge): ${windowsRaw.length}, после этапов: ${windowsRows.length}`);
  if (!windowsRows.length && windowsRaw.length) console.log('Пример строки Windows:', JSON.stringify(windowsRaw[0]));
})().catch((e) => { console.error('Ошибка:', e.message, e.cause); process.exit(1); });
