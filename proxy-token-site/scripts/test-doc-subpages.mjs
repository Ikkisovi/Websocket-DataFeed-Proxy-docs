import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const languageScript = fs.readFileSync(new URL("../public/language.js", import.meta.url), "utf8");
const docsBundle = fs.readFileSync(new URL("../public/assets/docs-page.js", import.meta.url), "utf8");

function isVisible(element) {
  if (!element) return false;
  for (let node = element; node; node = node.parentElement) {
    if (node.hidden) return false;
  }
  return true;
}

async function render(pathname, language = "zh", bundle = docsBundle) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: `https://leandata.uk${pathname}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  dom.window.localStorage.setItem("leandata.language", language);
  dom.window.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  dom.window.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ success: false, message: "test response", components: [] }),
  });
  dom.window.eval(languageScript);
  dom.window.eval(bundle);
  await new Promise(resolve => setTimeout(resolve, 30));
  return dom;
}

const home = await render("/docs/");
assert.match(home.window.document.body.textContent, /查找接口、了解参数|Find an endpoint/);
assert(home.window.document.querySelector('a[href="/docs/market/stocks/"]'));
assert(home.window.document.querySelector('a[href="/docs/financial/morningstar/"]'));
assert(home.window.document.querySelector('a[href="/docs/financial/eodhd/"]'));
assert(home.window.document.querySelector('a[href="/docs/universes/"]'));
home.window.LeandataI18n.destroy();
home.window.close();

// The token homepage embeds its own compiled copy of the docs navigation.
const tokenBundle = fs.readFileSync(new URL("../public/assets/token-page.js", import.meta.url), "utf8");
for (const language of ["zh", "en"]) {
  const embedded = await render("/", language, tokenBundle);
  for (const [path, times] of [["/docs/financial/eodhd/", [/06:45/, /18:15/]], ["/docs/financial/morningstar/", [/06:00/, /09:00/]], ["/docs/financial/sec/", [/05:00/]]]) {
    const link = embedded.window.document.querySelector(`a[href="${path}"]`);
    assert(link, `Embedded homepage is missing ${path}`);
    for (const time of times) assert.match(link.textContent, time);
  }
  assert(embedded.window.document.querySelector('a[href="/docs/universes/"]'));
  embedded.window.LeandataI18n.destroy();
  embedded.window.close();
  for (const path of ["/docs/financial/morningstar/", "/docs/financial/eodhd/", "/docs/financial/morningstar/morningstar-coverage/", "/docs/financial/eodhd/eodhd-coverage/", "/docs/financial/sec/", "/docs/financial/sec/sec-coverage/"]) {
    const page = await render(path, language);
    const schedule = page.window.document.querySelector("main [data-update-schedule]");
    assert(schedule, `Update guidance is missing on ${path}`);
    if (path.includes("/sec/")) {
      assert.match(schedule.textContent, /05:00/);
      assert.match(schedule.textContent, /15:35/);
      assert.match(schedule.textContent, /coverage/);
    } else if (path.includes("/eodhd/")) {
      assert.match(schedule.textContent, /06:45/);
      assert.match(schedule.textContent, /18:15/);
      assert.match(schedule.textContent, /coverage/);
    } else {
      assert.match(schedule.textContent, /06:00/);
      assert.match(schedule.textContent, /09:00/);
      assert.match(schedule.textContent, /coverage/);
      assert.match(schedule.textContent, language === "zh" ? /夏令时/ : /daylight saving/);
    }
    page.window.LeandataI18n.destroy();
    page.window.close();
  }
}

for (const language of ["zh", "en"]) {
  const schedule = await render("/docs/data-updates/", language);
  const main = schedule.window.document.querySelector("main");
  assert.match(main.textContent, language === "zh" ? /数据更新时间/ : /Data update schedule/);
  assert.match(main.textContent, /05:00/);
  assert.match(main.textContent, /15:35/);
  assert.match(main.textContent, /America\/New_York/);
  assert.match(main.textContent, /snapshot_id/);
  assert.equal(main.querySelectorAll("tbody tr").length, 10);
  assert.match(main.textContent, /06:45 · 18:15/);
  assert(schedule.window.document.querySelector('a[href="/docs/data-updates/"]'));
  schedule.window.LeandataI18n.destroy();
  schedule.window.close();
}

const stocks = await render("/docs/market/stocks/");
assert(isVisible(stocks.window.document.getElementById("stock-data-availability")));
assert(isVisible(stocks.window.document.getElementById("post-v1-history-bars")));
assert(!isVisible(stocks.window.document.getElementById("post-v1-options-contracts")));
assert(!isVisible(stocks.window.document.getElementById("get-post-v1-spectral-tick-flow")));
stocks.window.LeandataI18n.destroy();
stocks.window.close();

const options = await render("/docs/market/options/");
assert(isVisible(options.window.document.getElementById("post-v1-options-contracts")));
assert(!isVisible(options.window.document.getElementById("stock-data-availability")));
options.window.LeandataI18n.destroy();
options.window.close();

const statements = await render("/docs/financial/statements/");
assert(isVisible(statements.window.document.getElementById("financial-source-selector")));
assert(isVisible(statements.window.document.getElementById("fmp-income-statement")));
assert(!isVisible(statements.window.document.getElementById("fmp-ratios")));
statements.window.LeandataI18n.destroy();
statements.window.close();

const ratios = await render("/docs/financial/ratios-growth/");
assert(isVisible(ratios.window.document.getElementById("financial-source-selector")));
assert(isVisible(ratios.window.document.getElementById("fmp-ratios")));
assert(!isVisible(ratios.window.document.getElementById("fmp-income-statement")));
ratios.window.LeandataI18n.destroy();
ratios.window.close();

const subscriptions = await render("/docs/realtime/subscriptions/");
assert(isVisible(subscriptions.window.document.getElementById("subscribe")));
assert(!isVisible(subscriptions.window.document.getElementById("endpoint")));
assert(!isVisible(subscriptions.window.document.getElementById("reconnect")));
subscriptions.window.LeandataI18n.destroy();
subscriptions.window.close();

const morningstar = await render("/docs/financial/morningstar/");
assert(isVisible(morningstar.window.document.getElementById("morningstar-overview")));
assert(isVisible(morningstar.window.document.getElementById("morningstar-history")));
assert(isVisible(morningstar.window.document.getElementById("morningstar-coverage")));
assert.match(morningstar.window.document.querySelector("main").textContent, /有效 Premium 账户已包含/);
assert.match(morningstar.window.document.querySelector("main").textContent, /null/);
assert.equal(morningstar.window.document.getElementById("fmp-fundamentals-overview"), null);
morningstar.window.LeandataI18n.destroy();
morningstar.window.close();

const research = await render("/docs/market/research-signals/");
assert(isVisible(research.window.document.getElementById("spectral-overview")));
assert(isVisible(research.window.document.getElementById("spectral-methodology")));
assert(isVisible(research.window.document.getElementById("spectral-processing")));
assert(isVisible(research.window.document.getElementById("spectral-fields")));
assert(isVisible(research.window.document.getElementById("get-post-v1-spectral-tick-flow")));
assert.equal(research.window.document.querySelector('#spectral-overview img'), null);
assert(research.window.document.querySelector('#spectral-overview .provider-logo-frame svg'));
assert(!research.window.document.body.textContent.includes('quantconnect.png'));
assert.match(research.window.document.body.textContent, /executionperiodseconds/);
assert.match(research.window.document.body.textContent, /oa_underlying_sid/);
assert(!isVisible(research.window.document.getElementById("get-post-v1-indices-history")));

const indices = await render("/docs/market/indices/");
assert(isVisible(indices.window.document.getElementById("cash-indices-overview")));
assert(isVisible(indices.window.document.getElementById("get-post-v1-indices-minute")));
assert(isVisible(indices.window.document.getElementById("get-post-v1-indices-daily")));
assert(isVisible(indices.window.document.getElementById("get-post-v1-indices-history")));
assert(!isVisible(indices.window.document.getElementById("get-post-v1-spectral-tick-flow")));
indices.window.LeandataI18n.destroy();
indices.window.close();
research.window.LeandataI18n.destroy();
research.window.close();

const researchEn = await render("/docs/market/research-signals/", "en");
assert.match(researchEn.window.document.querySelector("#spectral-overview h2").textContent, /Spectral Tick-Flow Signal/);
assert.match(researchEn.window.document.body.textContent, /Composite execution-flow signal score/);
researchEn.window.LeandataI18n.destroy();
researchEn.window.close();

const morningstarEn = await render("/docs/financial/morningstar/", "en");
assert.match(morningstarEn.window.document.querySelector("#morningstar-overview").textContent, /Morningstar fundamentals/);
assert.match(morningstarEn.window.document.querySelector("main").textContent, /Included with your active Premium account/);
assert.match(morningstarEn.window.document.querySelector("main").textContent, /Query daily fundamentals/);
morningstarEn.window.LeandataI18n.destroy();
morningstarEn.window.close();

const stocksPage = await render("/docs/market/stocks/");
assert(stocksPage.window.document.querySelector('img[src="/assets/providers/alpaca.png"]'));
assert.match(stocksPage.window.document.body.textContent, /US Equities Market Data API/);
stocksPage.window.LeandataI18n.destroy();
stocksPage.window.close();

const financial = await render("/docs/financial/");
assert(financial.window.document.querySelector('img[src="/assets/providers/fmp-data.png"]'));
assert(financial.window.document.querySelector('img[src="/assets/providers/morningstar.png"]'));
assert(financial.window.document.querySelector('#financial-source-selector a[href="/docs/financial/eodhd/"]'));
financial.window.LeandataI18n.destroy();
financial.window.close();

process.stdout.write("independent docs subpages render, isolate content, and show provider branding\n");
