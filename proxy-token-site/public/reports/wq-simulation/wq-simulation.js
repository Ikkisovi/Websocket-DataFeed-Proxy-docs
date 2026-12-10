/* WorldQuant Simulation: list -> one alpha page -> compare. Same shell, language and editorial styling as /reports/factor-stats/. */
const $ = (s, r = document) => r.querySelector(s);
const ZH = {
  'Search signals, fields or expression…': '搜索信号、字段或表达式…', 'All': '全部', 'Signal': '信号', 'Score': '评分', 'Sharpe': 'Sharpe',
  'Fitness': 'Fitness', 'Returns': '年化收益', 'Drawdown': '最大回撤', 'Turnover': '换手', 'Concentration': '集中度', 'Cumulative PnL': '累计 PnL',
  'Compare': '对比', 'Clear': '清空', 'selected': '已选', 'Back': '返回', 'Expression': '表达式', 'Copy': '复制', 'Copied': '已复制',
  'What it combines': '组合了什么', 'Settings': '设置', 'IS checks': 'IS 检查', 'Simulation results': '模拟结果',
  'Cumulative PnL (% of book)': '累计 PnL（占账面 %）', 'Drawdown (% of book)': '回撤（占账面 %）', 'Sharpe to date': '截至当日累计 Sharpe',
  'Daily turnover': '每日换手', 'By year': '分年', 'Year': '年份', 'Stage': '阶段', 'PnL': 'PnL', 'Margin': 'Margin', 'Long / short': '多 / 空',
  'Daily PnL correlation': '日 PnL 相关性', 'Full period': '全区间', 'TRAIN 2019–21': 'TRAIN 2019–21', 'TEST 2022–23': 'TEST 2022–23',
  'Edit': '改动', 'Round': '轮次', 'Parent': '母体', 'Created': '创建时间', 'Period': '区间', 'Name': '名称', 'Result': '结果', 'Value': '值', 'Limit': '阈值',
  'Compare signals': '对比信号', 'Pick 2–8 signals in the list.': '请在列表中选择 2–8 个。', 'Yearly Sharpe': '分年 Sharpe', 'How to read this.': '阅读说明',
  'seed': '种子', 'Not available.': '暂无数据。', 'operators': '个算子', 'Alpha ID': 'Alpha ID', 'Neutralization': '中性化', 'Decay / truncation': 'Decay / 截断',
  'Universe': '股票池',
};
const NOTES = {
  zh: ['数据为 WorldQuant BRAIN 平台的模拟输出（USA，TOP1000，Delay 1），来自内部研究库。仅供内部查看，不得转发。',
    '评分 = 2019–2023 分年 Sharpe 均值 − 0.5 × 标准差 − 未通过检查的扣分。2022–2023 是 BRAIN 的 TEST 段，对这个评分而言是样本内。',
    '名称由表达式里实际参与计算的数据字段归并而来（NaN 保护条件不计），按出现次数排序；完整定义见表达式。',
    '曲线为 BRAIN 逐日返回的累计 PnL、截至当日的累计 Sharpe 和换手；日 PnL 由累计 PnL 差分得到。阴影为 TEST 段。'],
  en: ['WorldQuant BRAIN simulation output (USA, TOP1000, delay 1) from the internal research library. Internal view only; do not redistribute.',
    'Score = mean of yearly Sharpe 2019–2023 − 0.5 × std − penalties for failed checks. 2022–2023 is BRAIN TEST and is in-sample for this score.',
    'Names come from the data fields that feed the final signal (NaN guards excluded), ranked by use; the expression is the full definition.',
    'Curves are BRAIN daily cumulative PnL, Sharpe to date and turnover; daily PnL is the difference of cumulative PnL. Shading marks TEST.'],
};
const siteLang = () => (window.LeandataI18n && window.LeandataI18n.getLanguage && window.LeandataI18n.getLanguage()) || (function () { try { return localStorage.getItem('leandata.language'); } catch (e) { return null; } })() || 'zh';
const lang = { v: siteLang() === 'en' ? 'en' : 'zh' };
const tr = s => lang.v === 'zh' ? (ZH[s] ?? s) : s;
const L = (r, k) => r[`${k}_${lang.v}`] || r[`${k}_en`] || '';
const state = { idx: null, sort: 'score', dir: -1, q: '', comp: 'all', sel: [], cache: {}, corrWin: 'full' };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sgn = x => x == null ? '' : x > 0 ? 'pos' : x < 0 ? 'neg' : '';
const f2 = x => x == null ? '–' : (+x).toFixed(2);
const pct = (x, d = 1) => x == null ? '–' : (x * 100).toFixed(d) + '%';
const money = x => x == null ? '–' : (Math.abs(x) >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : Math.abs(x) >= 1e3 ? (x / 1e3).toFixed(1) + 'k' : x.toFixed(0));
const COLORS = [0, 1, 2, 3, 4, 5, 6, 7].map(i => `var(--s${i})`);
const conc = r => (r.checks.find(c => c.name === 'CONCENTRATED_WEIGHT') || {}).result || '–';
const ckcls = v => v === 'PASS' ? 'ok' : v === 'FAIL' ? 'bad' : 'pend';
const YEARS = ['2019', '2020', '2021', '2022', '2023'];
const COMP = {};

function paintShell() {
  const m = state.idx && state.idx.meta;
  $('#fs-title').textContent = lang.v === 'zh' ? 'WorldQuant 模拟' : 'WorldQuant Simulation';
  $('#fs-deck').textContent = lang.v === 'zh'
    ? '我们在 WorldQuant BRAIN 上模拟过、并保留在研究库中的信号：每个信号的组成、2019–2023 分年 Sharpe、逐日 PnL、回撤与换手，以及信号之间的相关性。'
    : 'Signals we simulated on WorldQuant BRAIN and kept in the research library: what each combines, yearly Sharpe 2019–2023, daily PnL, drawdown and turnover, and how signals correlate.';
  $('#asofw').textContent = m ? (lang.v === 'zh' ? `${m.members} 个信号 · 模拟区间 ${m.first} 至 ${m.last} · 更新于 ${m.generated_utc.slice(0, 10)}` : `${m.members} signals · simulated ${m.first} to ${m.last} · updated ${m.generated_utc.slice(0, 10)}`) : '';
  document.querySelectorAll('.nav a[data-t]').forEach(a => { a.textContent = a.dataset.t.split('|')[lang.v === 'en' ? 1 : 0]; });
  const b = document.querySelector('[data-ld-language-toggle]'); if (b) b.textContent = lang.v === 'en' ? '中文' : 'English';
  document.documentElement.lang = lang.v === 'en' ? 'en' : 'zh-CN';
}
window.addEventListener('leandata:languagechange', e => { lang.v = (e.detail && e.detail.language) === 'en' ? 'en' : 'zh'; paintShell(); route(false); });

async function load(id) {
  if (!state.cache[id]) state.cache[id] = fetch(`data/a/${id}.json`).then(r => r.json()).then(d => {
    const c = d.series.cum; d.series.daily = c.map((v, i) => i === 0 ? v : (v == null || c[i - 1] == null ? null : v - c[i - 1])); return d;
  });
  return state.cache[id];
}
function notes() { return `<div class="notes"><b>${tr('How to read this.')}</b><ul>${NOTES[lang.v].map(n => `<li>${esc(n)}</li>`).join('')}</ul></div>`; }

// ==================== List ====================
const COLS = [
  ['score', 'Score', r => r.score, f2, false], ['sharpe', 'Sharpe', r => r.stats.sharpe, f2, true], ['fitness', 'Fitness', r => r.stats.fitness, f2, true],
  ['returns', 'Returns', r => r.stats.returns, v => pct(v), false], ['drawdown', 'Drawdown', r => r.stats.drawdown, v => pct(v), true],
  ['turnover', 'Turnover', r => r.stats.turnover, v => pct(v, 0), true], ...YEARS.map(y => ['y' + y, y, r => r.years[y], f2, false]),
];
function sparkline(r) {
  const v = r.spark || []; if (v.length < 2) return '';
  const lo = Math.min(0, ...v), hi = Math.max(0, ...v), X = i => 3 + 132 * i / (v.length - 1), Y = x => 37 - 34 * (x - lo) / ((hi - lo) || 1);
  const d = v.map((x, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(x).toFixed(1)).join('');
  return `<svg class="nav-spark" viewBox="0 0 138 40" role="img" aria-label="${esc(tr('Cumulative PnL'))}"><title>${esc(tr('Cumulative PnL'))} · ${pct(v.at(-1))}</title><line x1="3" x2="135" y1="${Y(0)}" y2="${Y(0)}" class="nav-base"/><path d="${d}" fill="none" stroke="${v.at(-1) >= 0 ? 'var(--pos)' : 'var(--neg)'}" stroke-width="1.3"/></svg>`;
}
function list() {
  const idx = state.idx, q = state.q.toLowerCase();
  const comps = Object.keys(COMP).filter(k => idx.alphas.some(r => r.components.includes(k)));
  let rows = idx.alphas.filter(r => (state.comp === 'all' || r.components.includes(state.comp)) &&
    (!q || [r.title_zh, r.title_en, r.blurb_zh, r.blurb_en, r.code, r.id].some(s => String(s).toLowerCase().includes(q))));
  const col = COLS.find(c => c[0] === state.sort) || COLS[0];
  rows = rows.slice().sort((a, b) => { const x = col[2](a), y = col[2](b); return (x == null) - (y == null) || (x < y ? -1 : x > y ? 1 : 0) * state.dir; });
  $('#app').innerHTML = `
    <div class="controls"><input type="search" id="q" placeholder="${tr('Search signals, fields or expression…')}" value="${esc(state.q)}"></div>
    <div class="chips">${['all', ...comps].map(k => `<button class="chip" data-c="${k}" aria-pressed="${state.comp === k}">${k === 'all' ? tr('All') : esc(COMP[k][lang.v])}</button>`).join('')}</div>
    <div class="count">${rows.length} / ${idx.alphas.length}</div>
    <div class="tbl"><table><thead><tr><th></th><th class="alpha">${tr('Signal')}</th><th class="nav-column">${tr('Cumulative PnL')}</th>
      ${COLS.map(c => `<th data-k="${c[0]}" ${state.sort === c[0] ? `aria-sort="${state.dir < 0 ? 'descending' : 'ascending'}"` : ''}>${tr(c[1])}${state.sort === c[0] ? (state.dir < 0 ? ' ↓' : ' ↑') : ''}</th>`).join('')}<th>${tr('Concentration')}</th>
    </tr></thead><tbody>${rows.map(r => `<tr data-id="${r.id}" tabindex="0"><td class="ck"><input type="checkbox" data-s="${r.id}" ${state.sel.includes(r.id) ? 'checked' : ''} aria-label="select"></td>
      <td class="alpha">${esc(L(r, 'title'))}<span class="id">${esc([L(r, 'edit'), L(r, 'blurb')].filter(Boolean).join(' · '))}</span></td>
      <td class="nav-column">${sparkline(r)}</td>
      ${COLS.map(c => { const v = c[2](r); return `<td class="n ${c[4] ? '' : sgn(v)}">${c[3](v)}</td>`; }).join('')}<td class="${ckcls(conc(r))}">${esc(conc(r))}</td></tr>`).join('')}</tbody></table></div>
    <div class="cmpbar"><div class="box"><span>${state.sel.length} ${tr('selected')}</span>
      <button id="clr" ${state.sel.length ? '' : 'disabled'}>${tr('Clear')}</button>
      <button class="primary" id="cmp" ${state.sel.length >= 2 ? '' : 'disabled'}>${tr('Compare')}</button></div></div>
    ${notes()}`;
  const qi = $('#q'); qi.oninput = () => { state.q = qi.value; const p = qi.selectionStart; list(); const n = $('#q'); n.focus(); n.setSelectionRange(p, p); };
  document.querySelectorAll('.chip').forEach(b => b.onclick = () => { state.comp = b.dataset.c; list(); });
  document.querySelectorAll('th[data-k]').forEach(th => th.onclick = () => { const k = th.dataset.k; state.dir = state.sort === k ? -state.dir : -1; state.sort = k; list(); });
  document.querySelectorAll('tbody tr').forEach(t => {
    t.onclick = e => { if (!e.target.closest('td.ck')) location.hash = '#a/' + t.dataset.id; };
    t.onkeydown = e => { if (e.key === 'Enter') location.hash = '#a/' + t.dataset.id; };
  });
  document.querySelectorAll('input[data-s]').forEach(c => c.onchange = () => {
    const id = c.dataset.s; state.sel = c.checked ? [...state.sel, id].slice(-8) : state.sel.filter(x => x !== id); list();
  });
  $('#clr').onclick = () => { state.sel = []; list(); };
  $('#cmp').onclick = () => { location.hash = '#cmp/' + state.sel.join(','); };
}

// ==================== Chart ====================
function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x))), f = x / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }
function chart(el, dates, series, fmt, opts = {}) {
  const W = Math.max(320, Math.round(el.clientWidth || 760)), H = opts.h || 260, Lm = 52, R = 10, T = 12, B = 24;
  const n = dates.length, xs = i => Lm + (W - Lm - R) * i / Math.max(1, n - 1);
  let lo = Infinity, hi = -Infinity;
  series.forEach(s => s.values.forEach(v => { if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }));
  if (!isFinite(lo)) { el.innerHTML = `<div class="empty">${tr('Not available.')}</div>`; return; }
  if (opts.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (hi === lo) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
  const ys = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const ticks = []; { const st = niceStep((hi - lo) / 5); for (let v = Math.ceil(lo / st) * st; v <= hi; v += st) ticks.push(v); }
  const ti = dates.findIndex(d => d >= state.idx.meta.test_start);
  const yearIdx = []; dates.forEach((d, i) => { if (i === 0 || d.slice(0, 4) !== dates[i - 1].slice(0, 4)) yearIdx.push(i); });
  const path = vals => { let p = '', pen = false; vals.forEach((v, i) => { if (v == null) { pen = false; return; } p += (pen ? 'L' : 'M') + xs(i).toFixed(1) + ' ' + ys(v).toFixed(1); pen = true; }); return p; };
  el.innerHTML = `<div class="plot">${series.length > 1 ? `<div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>` : ''}
    <svg viewBox="0 0 ${W} ${H}" role="img">
      ${ti > 0 ? `<rect x="${xs(ti)}" y="${T}" width="${W - R - xs(ti)}" height="${H - T - B}" fill="var(--test)"/><text x="${W - R - 4}" y="${T + 11}" text-anchor="end">TEST</text>` : ''}
      ${ticks.map(v => `<line x1="${Lm}" x2="${W - R}" y1="${ys(v)}" y2="${ys(v)}" stroke="var(--line)"/><text x="${Lm - 6}" y="${ys(v) + 3.5}" text-anchor="end">${fmt(v)}</text>`).join('')}
      ${opts.zero ? `<line x1="${Lm}" x2="${W - R}" y1="${ys(0)}" y2="${ys(0)}" stroke="var(--muted)" stroke-dasharray="3 3"/>` : ''}
      ${yearIdx.map(i => `<text x="${xs(i) + 3}" y="${H - 6}">${dates[i].slice(0, 4)}</text>`).join('')}
      ${series.map(s => opts.area ? `<path d="${path(s.values)}L${xs(n - 1)} ${ys(0)}L${xs(0)} ${ys(0)}Z" fill="${s.color}" opacity=".16"/><path d="${path(s.values)}" fill="none" stroke="${s.color}" stroke-width="1.2"/>` : `<path d="${path(s.values)}" fill="none" stroke="${s.color}" stroke-width="${s.w || 1.6}" stroke-linejoin="round"/>`).join('')}
      <line class="xh" y1="${T}" y2="${H - B}" stroke="var(--muted)" visibility="hidden"/>
      ${series.map((s, k) => `<circle class="pt" data-k="${k}" r="3" fill="${s.color}" visibility="hidden"/>`).join('')}
      <rect class="hit" x="${Lm}" y="${T}" width="${W - Lm - R}" height="${H - T - B}" fill="transparent"/>
    </svg><div class="tip" hidden></div></div>`;
  const svg = el.querySelector('svg'), tip = el.querySelector('.tip'), xh = el.querySelector('.xh'), pts = el.querySelectorAll('.pt');
  const hit = svg.querySelector('.hit');
  hit.addEventListener('pointermove', e => {
    const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) * W / r.width;
    const i = Math.max(0, Math.min(n - 1, Math.round((x - Lm) / (W - Lm - R) * (n - 1))));
    xh.setAttribute('x1', xs(i)); xh.setAttribute('x2', xs(i)); xh.setAttribute('visibility', 'visible');
    pts.forEach(p => { const v = series[+p.dataset.k].values[i]; if (v == null) { p.setAttribute('visibility', 'hidden'); return; } p.setAttribute('cx', xs(i)); p.setAttribute('cy', ys(v)); p.setAttribute('visibility', 'visible'); });
    tip.innerHTML = `${dates[i]}<br>` + series.map(s => `${series.length > 1 ? `<span style="color:${s.color}">●</span> ${esc(s.name)} ` : ''}${s.values[i] == null ? '–' : fmt(s.values[i], true)}`).join('<br>');
    tip.hidden = false;
    const px = xs(i) * r.width / W, w = tip.offsetWidth;
    tip.style.left = (px + 12 + w > r.width ? px - w - 12 : px + 12) + 'px'; tip.style.top = '28px';
  });
  hit.addEventListener('pointerleave', () => { tip.hidden = true; xh.setAttribute('visibility', 'hidden'); pts.forEach(p => p.setAttribute('visibility', 'hidden')); });
}
const pctFmt = (v, t) => (v * 100).toFixed(t ? 2 : (Math.abs(v) < 0.1 ? 1 : 0)) + '%';
const numFmt = (v, t) => v.toFixed(t ? 2 : 1);
function drawdown(cum, book) { let peak = -Infinity; return cum.map(v => { if (v == null) return null; peak = Math.max(peak, v, 0); return (v - peak) / book; }); }

// ==================== Signal page ====================
async function alphaPage(id, token) {
  const r = state.idx.alphas.find(a => a.id === id);
  if (!r) { $('#app').innerHTML = `<div class="empty">${tr('Not available.')}</div>`; return; }
  const s = r.stats, set = r.settings;
  $('#app').innerHTML = `<div class="crumb"><a href="#">← ${tr('Back')}</a></div>
    <h2 class="title">${esc(L(r, 'title'))}</h2>
    <div class="tags">${r.components.map(k => `<span class="tag">${esc(COMP[k] ? COMP[k][lang.v] : k)}</span>`).join('')}
      <span class="tag alt">${esc(set.universe)} · ${esc(set.region)} D${esc(set.delay)}</span><span class="tag alt">${esc(set.neutralization)}</span>
      ${L(r, 'edit') ? `<span class="tag alt">${esc(L(r, 'edit'))}</span>` : `<span class="tag alt">${tr('seed')}</span>`}</div>
    <div class="defn">
      <div class="card"><h3>${tr('What it combines')}</h3><p class="expl">${esc(L(r, 'blurb'))}</p>
        <div class="codehead" style="margin-top:20px"><h3>${tr('Expression')} · ${r.operators ?? '–'} ${tr('operators')}</h3><button class="txtbtn" id="copy">${tr('Copy')}</button></div>
        <pre class="code">${esc(r.code.split(';').join(';\n'))}</pre></div>
      <div class="card"><h3>${tr('Settings')}</h3><dl class="kv">
        <dt>${tr('Universe')}</dt><dd>${esc(set.region)} ${esc(set.universe)} · delay ${esc(set.delay)}</dd>
        <dt>${tr('Neutralization')}</dt><dd>${esc(set.neutralization)}</dd>
        <dt>${tr('Decay / truncation')}</dt><dd>${esc(set.decay)} / ${esc(set.truncation)}</dd>
        <dt>${tr('Period')}</dt><dd>${esc(set.startDate)} → ${esc(set.endDate)}</dd>
        <dt>${tr('Edit')}</dt><dd>${esc(r.edit_en || tr('seed'))}</dd>
        <dt>${tr('Round')}</dt><dd>${esc(r.round)}</dd>
        <dt>${tr('Alpha ID')}</dt><dd>${esc(r.id)}</dd>
        <dt>${tr('Created')}</dt><dd>${esc((r.created || '').slice(0, 10))}</dd></dl>
        <h3>${tr('IS checks')}</h3><table class="mini"><thead><tr><th>${tr('Name')}</th><th>${tr('Value')}</th><th>${tr('Limit')}</th><th>${tr('Result')}</th></tr></thead><tbody>
        ${r.checks.map(c => `<tr><td class="mono" style="font-size:11px">${esc(c.name)}</td><td class="n">${c.value == null ? '–' : esc(c.value)}</td><td class="n">${c.limit == null ? '–' : esc(c.limit)}</td><td class="${ckcls(c.result)}">${esc(c.result)}</td></tr>`).join('')}
        </tbody></table></div></div>
    <div class="measured"><h2>${tr('Simulation results')}</h2></div>
    <div class="stats">${[['Score', f2(r.score), sgn(r.score)], ['Sharpe', f2(s.sharpe), ''], ['Fitness', f2(s.fitness), ''], ['Returns', pct(s.returns), sgn(s.returns)],
      ['Drawdown', pct(s.drawdown), ''], ['Turnover', pct(s.turnover), ''], ['Margin', s.margin == null ? '–' : (s.margin * 1e4).toFixed(2) + '‱', ''],
      ['PnL', money(s.pnl), sgn(s.pnl)], ['Long / short', `${s.longCount ?? '–'}/${s.shortCount ?? '–'}`, '']]
      .map(([k, v, c]) => `<div class="stat"><div class="k">${tr(k)}</div><div class="v ${c}">${v}</div></div>`).join('')}</div>
    <div class="card chart-full"><h3>${tr('Cumulative PnL (% of book)')}</h3><div id="ch-cum"></div></div>
    <div class="grid2"><div class="card"><h3>${tr('Drawdown (% of book)')}</h3><div id="ch-dd"></div></div>
      <div class="card"><h3>${tr('Sharpe to date')}</h3><div id="ch-sh"></div></div>
      <div class="card"><h3>${tr('Daily turnover')}</h3><div id="ch-to"></div></div>
      <div class="card"><h3>${tr('By year')}</h3><div id="yt" style="overflow-x:auto"></div></div></div>
    ${notes()}`;
  $('#copy').onclick = () => navigator.clipboard.writeText(r.code).then(() => { $('#copy').textContent = tr('Copied'); setTimeout(() => { const b = $('#copy'); if (b) b.textContent = tr('Copy'); }, 1200); });
  const d = await load(id), dates = state.idx.dates;
  if (token !== state.route) return;
  chart($('#ch-cum'), dates, [{ name: 'PnL', color: 'var(--s0)', values: d.series.cum.map(v => v == null ? null : v / r.book) }], pctFmt, { zero: true, h: 280 });
  chart($('#ch-dd'), dates, [{ name: 'DD', color: 'var(--neg)', values: drawdown(d.series.cum, r.book) }], pctFmt, { zero: true, area: true, h: 200 });
  chart($('#ch-sh'), dates, [{ name: 'Sharpe', color: 'var(--s2)', values: d.series.sharpe || [] }], numFmt, { zero: true, h: 200 });
  chart($('#ch-to'), dates, [{ name: 'Turnover', color: 'var(--s4)', values: d.series.turnover || [], w: 1 }], pctFmt, { h: 200 });
  $('#yt').innerHTML = `<table class="mini"><thead><tr><th>${tr('Year')}</th><th>${tr('Sharpe')}</th><th>${tr('Returns')}</th><th>${tr('Drawdown')}</th><th>${tr('Turnover')}</th><th>${tr('Fitness')}</th><th>${tr('PnL')}</th><th>${tr('Stage')}</th></tr></thead><tbody>
    ${d.yearly.filter(y => y.sharpe != null).map(y => `<tr class="${y.stage === 'TEST' ? 'test' : ''}"><td class="mono">${esc(y.year)}</td><td class="n ${sgn(y.sharpe)}">${f2(y.sharpe)}</td><td class="n ${sgn(y.returns)}">${pct(y.returns)}</td><td class="n">${pct(y.drawdown)}</td><td class="n">${pct(y.turnover)}</td><td class="n">${f2(y.fitness)}</td><td class="n ${sgn(y.pnl)}">${money(y.pnl)}</td><td class="dim">${esc(y.stage)}</td></tr>`).join('')}</tbody></table>`;
}

// ==================== Compare ====================
function corr(a, b, keep) {
  let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let i = 1; i < a.length; i++) { if (!keep(i) || a[i] == null || b[i] == null) continue; n++; sa += a[i]; sb += b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; sab += a[i] * b[i]; }
  if (n < 20) return null; const cov = sab / n - sa / n * sb / n, va = saa / n - (sa / n) ** 2, vb = sbb / n - (sb / n) ** 2;
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : null;
}
async function comparePage(ids, token) {
  ids = ids.filter(id => state.idx.alphas.some(a => a.id === id)).slice(0, 8); state.sel = ids.slice();
  const rows = ids.map(id => state.idx.alphas.find(a => a.id === id)), short = (r, k) => `${k + 1}. ${L(r, 'title')}`;
  $('#app').innerHTML = `<div class="crumb"><a href="#">← ${tr('Back')}</a></div><h2 class="title">${tr('Compare signals')}</h2>
    ${ids.length < 2 ? `<div class="empty">${tr('Pick 2–8 signals in the list.')}</div>` : `
    <div class="card"><h3>${tr('Yearly Sharpe')}</h3><div style="overflow-x:auto"><table class="mini"><thead><tr><th>${tr('Signal')}</th><th>${tr('Score')}</th><th>${tr('Sharpe')}</th><th>${tr('Turnover')}</th>${YEARS.map(y => `<th>${y}</th>`).join('')}<th>${tr('Concentration')}</th></tr></thead><tbody>
      ${rows.map((r, k) => `<tr><td style="white-space:normal"><span class="dot" style="background:${COLORS[k]}"></span><a href="#a/${r.id}" style="color:inherit">${esc(short(r, k))}</a>${L(r, 'edit') ? ` <span class="dim">· ${esc(L(r, 'edit'))}</span>` : ''}</td><td class="n ${sgn(r.score)}">${f2(r.score)}</td><td class="n">${f2(r.stats.sharpe)}</td><td class="n">${pct(r.stats.turnover, 0)}</td>${YEARS.map(y => `<td class="n ${sgn(r.years[y])}">${f2(r.years[y])}</td>`).join('')}<td class="${ckcls(conc(r))}">${conc(r)}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card chart-full"><h3>${tr('Cumulative PnL (% of book)')}</h3><div id="ch-cum"></div></div>
    <div class="grid2"><div class="card"><h3>${tr('Drawdown (% of book)')}</h3><div id="ch-dd"></div></div>
      <div class="card"><div class="codehead"><h3>${tr('Daily PnL correlation')}</h3><div class="seg" id="cw">${[['full', 'Full period'], ['train', 'TRAIN 2019–21'], ['test', 'TEST 2022–23']].map(([k, l]) => `<button data-w="${k}" aria-pressed="${state.corrWin === k}">${tr(l)}</button>`).join('')}</div></div><div id="cm" style="overflow-x:auto"></div></div></div>`}
    ${notes()}`;
  if (ids.length < 2) return;
  const ds = await Promise.all(ids.map(load)), dates = state.idx.dates;
  if (token !== state.route) return;
  chart($('#ch-cum'), dates, rows.map((r, k) => ({ name: String(k + 1), color: COLORS[k], values: ds[k].series.cum.map(v => v == null ? null : v / r.book) })), pctFmt, { zero: true, h: 320 });
  chart($('#ch-dd'), dates, rows.map((r, k) => ({ name: String(k + 1), color: COLORS[k], values: drawdown(ds[k].series.cum, r.book), w: 1.1 })), pctFmt, { zero: true, h: 220 });
  const paint = () => {
    const ts = state.idx.meta.test_start, keep = { full: () => true, train: i => dates[i] < ts, test: i => dates[i] >= ts }[state.corrWin];
    $('#cm').innerHTML = `<table class="corr"><thead><tr><th></th>${rows.map((r, k) => `<th><span class="dot" style="background:${COLORS[k]}"></span>${k + 1}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r, a) => `<tr><th><span class="dot" style="background:${COLORS[a]}"></span>${a + 1}</th>${rows.map((_, b) => {
        const c = a === b ? 1 : corr(ds[a].series.daily, ds[b].series.daily, keep);
        const bg = c == null ? '' : `background:color-mix(in srgb, ${c >= 0 ? '#486455' : '#b78b70'} ${Math.round(Math.abs(c) * 40)}%, transparent)`;
        return `<td style="${bg}">${c == null ? '–' : c.toFixed(2)}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`;
    document.querySelectorAll('#cw button').forEach(b => { b.setAttribute('aria-pressed', state.corrWin === b.dataset.w); b.onclick = () => { state.corrWin = b.dataset.w; paint(); }; });
  };
  paint();
}

// ==================== Router ====================
function route(scroll = true) {
  const h = decodeURIComponent(location.hash.slice(1)), token = ++state.route;
  if (h.startsWith('a/')) alphaPage(h.slice(2), token);
  else if (h.startsWith('cmp/')) comparePage(h.slice(4).split(',').filter(Boolean), token);
  else list();
  if (scroll) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => route());
fetch('data/index.json').then(r => r.json()).then(idx => {
  state.idx = idx; Object.assign(COMP, idx.components); state.route = 0; paintShell(); route(false);
}).catch(e => { $('#app').innerHTML = `<div class="empty">${esc(String(e))}</div>`; });
