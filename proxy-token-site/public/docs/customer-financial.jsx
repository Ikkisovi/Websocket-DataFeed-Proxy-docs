import React from "react";
import { DocContent } from "./doc-components.jsx";
import { DOC_PATHS, docArticlePath } from "./doc-navigation.mjs";

const EXAMPLE_VERSION = "ca3a6c3e75980b9a66f9d71e250b37258e6713b1839e47dbdfde3163bdbc3bdd";
const PREMIUM_EN = "Included with your active Premium account: Morningstar fundamentals history (frozen at 2026-10-26), corporate events and universe member lists. Use your existing token. No extra purchase or new token is needed.";
const PREMIUM_ZH = "有效 Premium 账户已包含 Morningstar 基本面历史（已停更于 2026-10-26）、公司事件和 universe 股票名单。沿用现有 token 即可，无需额外购买或新建 token。";
function Premium({ isZh }) { return <p className="callout">{isZh ? PREMIUM_ZH : PREMIUM_EN}</p>; }
function DailyUpdate({ isZh }) {
  return <div className="callout" data-update-schedule="true">
    <strong>{isZh ? "已停更：Morningstar 日度数据的最后一个交易日是 2026-10-26，之后不再更新；历史数据仍可查询。需要持续更新的财报请使用 SEC 财报。" : "No longer updated: the last Morningstar daily session is 2026-10-26 and nothing newer will be added; history stays queryable. Use SEC fundamentals for continuously updated financial statements."}</strong>{" "}
    {isZh ? "coverage 接口会显示 2026-10-26 之后的交易日均无观测值，这是停更，不是缺数据。" : "The coverage endpoint shows no observed sessions after 2026-10-26; that is the freeze, not missing data."}{" "}
    <a href={DOC_PATHS.financialSec}>{isZh ? "SEC 财报 →" : "SEC fundamentals →"}</a>
  </div>;
}
function Fields({ isZh, rows }) {
  return <div style={{ overflowX: "auto" }}><table className="tbl"><thead><tr><th>{isZh ? "字段" : "Field"}</th><th>{isZh ? "怎么用" : "How to use it"}</th></tr></thead><tbody>{rows.map(([key, en, zh]) => <tr key={key}><td><code style={{ overflowWrap: "anywhere", whiteSpace: "normal" }}>{key}</code></td><td>{isZh ? zh : en}</td></tr>)}</tbody></table></div>;
}
const auth = '-H "Authorization: Bearer <YOUR_PREMIUM_TOKEN>"';

export function UniverseCustomerBody({ articleId, isZh }) {
  const t = (en, zh) => isZh ? zh : en;
  return <DocContent articleId={articleId} data-no-i18n="true" style={{ maxWidth: 860 }}>
    <h2 id="universe-overview" className="display-title">{t("Universe member lists", "Universe 股票名单")}</h2>
    <Premium isZh={isZh} />
    <p>{t("Get a snapshot of a stock list or universe, with symbols, security IDs and a version you can save. Choose a universe_id that has been published or provided to you.", "查询一份股票名单或股票池的快照，获取股票代码、证券 ID 和可保存的版本。具体可查哪些名单，以已发布或提供给你的 universe_id 为准。")}</p>
    <div className="card" style={{ padding: 20, margin: "20px 0" }}>
      <strong>{t("Current example: NDX_SPX", "当前示例：NDX_SPX")}</strong>
      <p>{t("This example combines SPY and QQQ holdings as an approximation of the S&P 500 and Nasdaq-100. It can differ from the official index lists. Other lists may have different sources; check the response for the list you request.", "这个示例合并 SPY、QQQ 的持仓，近似标普 500 和纳斯达克 100，和指数官方名单可能不同。其他名单的来源可能不同，请查看各自的返回说明。")}</p>
      <p>{t("The version provided on October 20, 2026 has one independently available list, NDX_SPX, with 519 stocks. This is a dated example; counts and versions can change.", "2026 年 10 月 20 日这次提供的版本中，仅有 NDX_SPX 这一份可独立查询的名单，共 519 只股票。这是带日期的示例，数量和版本会变化。")}</p>
    </div>
    <p>{t("History reads saved versions. It does not provide a member list for any date you choose.", "历史查询只能读取已保存版本，不能任选日期获取当日名单。")}</p>
    <h3>{t("Useful response fields", "值得保存的字段")}</h3>
    <Fields isZh={isZh} rows={[
      ["universe_id", "The published or provided ID of the stock list you requested.", "请求的股票名单 ID，使用已发布或提供给你的值。"],
      ["snapshot_id", "The version of this list. Save it to read the same version again.", "这份名单的版本；保存它，以后可以读回同一版本。"],
      ["member_count / members", "How many stocks the list contains, and the stocks themselves.", "股票数量和完整股票列表。"],
      ["members[].symbol.id / value", "The security ID and display symbol. Keep the ID as well as the ticker, since tickers can change.", "证券 ID 和显示代码。代码可能变更，保存时请同时保留 ID。"],
      ["membership_kind / is_index_exact", "How this list was formed. In the example, etf_proxy and false indicate an approximation based on ETF holdings.", "这份名单的来源。示例中的 etf_proxy 和 false 表示使用 ETF 持仓近似指数。"],
      ["time / end_time / observed_at_utc", "The list's time range and when it was recorded. These do not tell you the latest available financial or event date.", "名单对应的时间范围及记录时间，不能据此判断基本面或事件数据更新到了哪一天。"],
    ]} />
    <h3>{t("A short example", "简短示例")}</h3>
    <p>{t("Selected fields from the October 20 example, showing one stock. The actual members array contains the full list.", "以下节选自 10 月 20 日的示例，只展示一只股票；实际 members 数组包含完整名单。")}</p>
    <pre className="code">{JSON.stringify({universe_id:"NDX_SPX",snapshot_id:EXAMPLE_VERSION,member_count:519,membership_kind:"etf_proxy",is_index_exact:false,members:[{symbol:{id:"AAPL R735QTJ8XC9X",value:"AAPL"}}]},null,2)}</pre>
    <p><a href={docArticlePath("universes", "universe-read")}>{t("Get and save a member list →", "查询与保存名单 →")}</a></p>

    <h2 id="universe-read" className="display-title">{t("Get and save a member list", "查询与保存名单")}</h2>
    {articleId && <Premium isZh={isZh} />}
    <p>{t("Use these routes for any published or provided universe_id:", "对已发布或提供的 universe_id，统一使用以下路由：")}</p>
    <pre className="code">{`GET /v1/universes/{universe_id}/snapshots/current
GET /v1/universes/{universe_id}/snapshots/{snapshot_id}`}</pre>
    <h3>{t("1. Get the latest available list", "1. 获取最新可用名单")}</h3>
    <p>{t("Replace <UNIVERSE_ID> with a published or provided list ID and the token placeholder with your existing token. This saves the response to universe.json and the headers to headers.txt.", "将 <UNIVERSE_ID> 换成已发布或提供给你的名单 ID，token 占位符换成现有 token。下面会把名单保存为 universe.json，响应头保存为 headers.txt。")}</p>
    <pre className="code">{`curl --fail-with-body \\
  "https://api.leandata.uk/v1/universes/<UNIVERSE_ID>/snapshots/current" \\
  ${auth} \\
  -D headers.txt -o universe.json`}</pre>
    <h3>{t("2. Keep the version for later", "2. 保存版本，方便以后重读")}</h3>
    <p>{t("Keep the JSON file, universe_id and snapshot_id. To read that same version later, use the same <UNIVERSE_ID> and replace <SNAPSHOT_ID> with the returned value. A saved older version can still be read when current is too old.", "保留 JSON 文件、universe_id 和 snapshot_id。以后要读回同一版本，使用相同的 <UNIVERSE_ID>，把 <SNAPSHOT_ID> 换成返回值。即使 current 已过期，仍可以按已保存的 ID 读取旧版本。")}</p>
    <pre className="code">{`curl --fail-with-body \\
  "https://api.leandata.uk/v1/universes/<UNIVERSE_ID>/snapshots/<SNAPSHOT_ID>" \\
  ${auth}`}</pre>
    <p>{t("These shortcuts also return a universe member list. You can choose a published or provided list with the optional universe_id parameter; when omitted, they currently default to NDX_SPX. A member list does not describe all available financial or event data.", "下面两个便捷地址也可返回 universe 股票名单。可选传 universe_id 来指定已发布或提供的名单；省略时目前默认使用 NDX_SPX。股票名单不代表基本面或事件数据的完整覆盖范围。")}</p>
    <pre className="code">{`GET https://api.leandata.uk/v1/fundamentals/morningstar/universe/current
GET https://api.leandata.uk/v1/events/eodhd/universe/current`}</pre>
    <p>{t("All four routes use GET. The shortcuts accept only the optional universe_id parameter; the generic routes accept no query parameters. There is no date or version-list endpoint. Components of a list are only separately queryable if their own universe_id has been provided.", "以上四条路由均使用 GET。两个便捷地址仅接受可选的 universe_id 参数；通用路由不接受查询参数。目前没有按日期查询或列出所有版本的接口。名单的组成部分只有单独提供了 universe_id 才能独立查询。")}</p>
    <h3>{t("Check whether the list changed", "检查名单是否变化")}</h3>
    <p>{t("Save the ETag from the response headers. Send it back as If-None-Match on your next request, keeping the quotes. A 304 response means you can reuse your saved file; it has no new response body. current uses Cache-Control: no-cache, so check before reusing it.", "保存响应头里的 ETag，下次请求通过 If-None-Match 原样传回，保留引号。返回 304 时可继续使用保存的文件，没有新的正文。current 的 Cache-Control 为 no-cache，复用前应重新检查。")}</p>
    <pre className="code">{`curl --include \\
  "https://api.leandata.uk/v1/universes/<UNIVERSE_ID>/snapshots/current" \\
  ${auth} \\
  -H 'If-None-Match: "<PREVIOUS_ETAG>"'`}</pre>
    <h3>{t("If you cannot get a list", "拿不到名单时怎么办")}</h3>
    <Fields isZh={isZh} rows={[
      ["400", "Remove unsupported or repeated parameters.", "移除不支持或重复的参数。"],
      ["401 / 403", "Check that the token is valid and the account has active Premium access.", "检查 token 是否有效，以及账户的 Premium 是否仍有效。"],
      ["503", "No usable list is available, current is too old, or the service is temporarily unavailable. Retry later or read a version you already saved. Do not treat this as an empty list.", "暂时没有可用名单、current 已过期，或服务暂时不可用。稍后重试，或读取已保存版本；不要把错误当成空名单。"],
    ]} />
    <p>{t("current requires its recorded time and all list/component end times to be within the last 96 hours, including weekends, and not in the future. Financial and event dates should be checked through each source's coverage endpoint.", "current 的记录时间以及名单和各组成部分的结束时间都须在最近 96 小时内（含周末），且不能是未来时间。基本面和事件数据的可用日期，请分别查看各自的 coverage 接口。")}</p>
    <p><a href={DOC_PATHS.financialMorningstar}>Morningstar</a>{" · "}<a href={DOC_PATHS.financialEodhd}>{t("Corporate events", "公司事件")}</a></p>
  </DocContent>;
}

export function MorningstarCustomerBody({ articleId, isZh }) {
  const t = (en, zh) => isZh ? zh : en;
  return <DocContent articleId={articleId} data-no-i18n="true" style={{ maxWidth: 860 }}>
    <h2 id="morningstar-overview" className="display-title">{t("Morningstar fundamentals", "Morningstar 基本面")}</h2>
    <Premium isZh={isZh} />
    <DailyUpdate isZh={isZh} />
    <p>{t("Look up daily company fundamentals such as revenue, net income, cash flow and valuation metrics. Start with available dates, then request the stocks and fields you need.", "查询公司每天可用的营收、净利润、现金流和估值等基本面指标。先查看可用日期，再选择股票和需要的字段。")}</p>
    <p><a href={docArticlePath("financial-morningstar", "morningstar-history")}>{t("Query daily fundamentals →", "查询日度基本面 →")}</a>{" · "}<a href={docArticlePath("financial-morningstar", "morningstar-coverage")}>{t("Check available dates →", "查看可用日期 →")}</a></p>
    <p>{t("A universe member list can help you choose stocks. Morningstar coverage is checked separately: a list does not guarantee data for every member and date, and its date is not Morningstar's latest data date.", "Universe 名单可用于选择股票，Morningstar 的覆盖范围则需单独查看；名单不保证每个成员在每一天都有基本面数据，名单日期也不是 Morningstar 的最新数据日期。")}</p>
    <p><a href={DOC_PATHS.universes}>{t("About universe member lists →", "了解 universe 股票名单 →")}</a></p>

    <h2 id="morningstar-history" className="display-title">{t("Query daily fundamentals", "查询日度基本面")}</h2>
    {articleId && <Premium isZh={isZh} />}
    <p>{t("Use GET /v1/fundamentals/morningstar/daily/history. The example asks for three fields for AAPL. Replace the dates with dates available in coverage.", "使用 GET /v1/fundamentals/morningstar/daily/history。下面查询 AAPL 的三项指标；使用时请换成 coverage 中可用的日期。")}</p>
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/fundamentals/morningstar/daily/history" \\
  ${auth} \\
  --data-urlencode "symbols=AAPL" \\
  --data-urlencode "start=2026-10-15" \\
  --data-urlencode "end=2026-10-15" \\
  --data-urlencode "fields=market_cap,total_revenue,net_income"`}</pre>
    <Fields isZh={isZh} rows={[
      ["symbols / sids", "Select up to 100 tickers or security IDs. Use sids if a ticker is ambiguous.", "最多选择 100 个股票代码或证券 ID；代码有歧义时使用 sids。"],
      ["start / end", "Inclusive YYYY-MM-DD dates. Without a stock filter, request at most seven days.", "包含起止日期，格式 YYYY-MM-DD；不筛选股票时，最多查询七天。"],
      ["fields / limit", "Comma-separated fields; omit fields for all available fields. Up to 500 rows per page.", "fields 用逗号分隔；省略则返回全部字段。每页最多 500 行。"],
      ["rows[].date / symbol / qc_sid", "The data date, display symbol and security ID.", "数据日期、显示代码和证券 ID。"],
      ["rows[].values", "Requested values keyed by field name. null means unavailable, not zero.", "按字段名返回指标值。null 表示缺失，不是零。"],
      ["snapshot / next_offset / truncated", "When truncated is true, send snapshot and next_offset as offset for the next page, keeping the same filters and dates.", "truncated 为 true 时，将 snapshot 和 next_offset（作为 offset）传回获取下一页，筛选条件及日期保持不变。"],
    ]} />
    <p>{t("Keep the original response, dates and security IDs with any saved results. The snapshot value keeps pagination on the same selection; it is different from a universe snapshot_id.", "保存结果时，一并保留原始响应、日期和证券 ID。这里的 snapshot 用于固定分页结果，与 universe 的 snapshot_id 不同。")}</p>

    <h2 id="morningstar-coverage" className="display-title">{t("Available dates and missing data", "可用日期与缺失数据")}</h2>
    <DailyUpdate isZh={isZh} />
    <pre className="code">{`curl "https://api.leandata.uk/v1/fundamentals/morningstar/daily/coverage" \\
  ${auth}`}</pre>
    <p>{t("Use this response to find available dates and stocks before requesting history. Morningstar has its own date range; do not copy the latest date from corporate events or a universe member list.", "先用这个接口查看可用日期和股票，再查询历史。Morningstar 有自己的日期范围，不能直接套用公司事件或 universe 名单的最新日期。")}</p>
    <p>{t("An empty result means no rows matched your selection. Check the dates and stock ID. Leave missing dates and null values as missing. For 401 or 403, check your existing token and Premium validity; for a temporary service error, retry later.", "结果为空表示所选范围没有匹配记录，请检查日期和股票 ID。缺失日期和 null 值应保持缺失。遇到 401 或 403，检查现有 token 和 Premium 有效期；服务暂时出错时稍后重试。")}</p>
  </DocContent>;
}

function SecPlan({ isZh }) {
  return <p className="callout">{isZh
    ? "Standard 和 Premium 账户可用，沿用现有 token 即可；Free 套餐不可用（返回 403 free_tier_capability_denied）。"
    : "Available on Standard and Premium accounts with your existing token. The Free plan is not included (403 free_tier_capability_denied)."}</p>;
}
function SecUpdate({ isZh }) {
  return <div className="callout" data-update-schedule="true">
    <strong>{isZh ? "更新时间：每天纽约时间 05:00 日增量；周一至周五 07:00、09:00、11:00、13:00、15:00、15:35 盘中增量。" : "Updates: a daily increment at 05:00 New York time, plus intraday refreshes at 07:00, 09:00, 11:00, 13:00, 15:00 and 15:35 on weekdays."}</strong>{" "}
    {isZh ? "每次构建校验、回读通过后才切换为当前版本；以 coverage 返回的 build_id、committed_at 和日期范围为准。" : "Each build becomes current only after validation and readback pass; use build_id, committed_at and the date range from coverage as the actual version."}
  </div>;
}
const SEC_FIELD_ROWS = [
  ["total_revenue / total_revenue_3m", "Revenue: the latest fiscal year as filed in the annual report, and the latest single quarter (_3m).", "营收：最近财年（年报）数值，以及最近单季（_3m）。"],
  ["operating_income / operating_income_3m", "Operating income: latest fiscal year and latest quarter.", "营业利润：最近财年与最近单季。"],
  ["net_income / net_income_3m", "Net income: latest fiscal year and latest quarter.", "净利润：最近财年与最近单季。"],
  ["operating_cash_flow / operating_cash_flow_3m", "Cash from operations: latest fiscal year and latest quarter.", "经营现金流：最近财年与最近单季。"],
  ["capital_expenditure / capital_expenditure_3m", "Capital expenditure: latest fiscal year and latest quarter; negative numbers.", "资本开支：最近财年与最近单季；为负数。"],
  ["total_assets / total_liabilities / cash_and_equivalents / stockholders_equity", "Balance sheet from the latest filing (quarterly or annual).", "最近一次申报（季报或年报）的资产负债表数值。"],
  ["total_assets_12m / total_liabilities_12m / cash_and_equivalents_12m / stockholders_equity_12m", "The same items at the latest fiscal year-end.", "同一项目在最近财年末的数值。"],
];
export function SecCustomerBody({ articleId, isZh }) {
  const t = (en, zh) => isZh ? zh : en;
  const sauth = '-H "Authorization: Bearer <YOUR_TOKEN>"';
  return <DocContent articleId={articleId} data-no-i18n="true" style={{ maxWidth: 860 }}>
    <h2 id="sec-overview" className="display-title">{t("SEC fundamentals", "SEC 财报")}</h2>
    <SecPlan isZh={isZh} />
    <SecUpdate isZh={isZh} />
    <p>{t("Company fundamentals built by LeanData directly from SEC EDGAR filings (XBRL company facts and, when needed, the filing's inline XBRL). It covers about 840 NDX and SPX companies, past and present, from 2015, with 18 fields: revenue, operating income, net income, operating cash flow and capital expenditure (latest fiscal year and latest quarter), plus total assets, liabilities, cash and equity (latest filing and fiscal year-end).", "LeanData 直接从 SEC EDGAR 财报（XBRL company facts，必要时解析财报内联 XBRL）自建的公司基本面。覆盖约 840 家 NDX 和 SPX 历史与现有成分公司，2015 年起，共 18 个字段：营收、营业利润、净利润、经营现金流、资本开支（最近财年与最近单季），以及总资产、总负债、现金和股东权益（最近一次申报与财年末）。")}</p>
    <p>{t("Values are point in time by SEC filing date: a value becomes visible on the first session strictly after its filing, and a restatement is added as a later run without changing earlier ones. Back-tests can therefore read exactly what was public on each day.", "数值按 SEC 申报日做时点（PIT）：一项数值从申报日之后的第一个交易日起可见；重述作为新的区间追加，不改写之前的值。因此回测可以按天读到当时已公开的数据。")}</p>
    <p>{t("Amounts are in the reporting currency as filed and are not converted. Foreign private issuers file annually, so they carry annual values only. To keep results comparable with Morningstar, each company's definition of net income, operating income, capital expenditure and total liabilities was chosen to match Morningstar where the filings allow; coverage reports the field-level agreement.", "金额为申报原币种，不做换算。外国私人发行人只按年申报，因此只有年度数值。为便于与 Morningstar 对照，净利润、营业利润、资本开支和总负债的口径按公司选择，在财报允许的范围内与 Morningstar 一致；各字段的一致率见 coverage。")}</p>
    <p><a href={docArticlePath("financial-sec", "sec-history")}>{t("Query SEC fundamentals →", "查询 SEC 财报 →")}</a>{" · "}<a href={docArticlePath("financial-sec", "sec-coverage")}>{t("Coverage and validation →", "覆盖范围与校验 →")}</a>{" · "}<a href={DOC_PATHS.financialMorningstar}>Morningstar</a></p>

    <h2 id="sec-history" className="display-title">{t("Query SEC fundamentals", "查询 SEC 财报")}</h2>
    {articleId && <SecPlan isZh={isZh} />}
    <p>{t("Use GET or POST /v1/fundamentals/sec/history. Each row is a run: one value that stays in effect from start_date to end_date (inclusive sessions). Rows overlapping your start–end window are returned.", "使用 GET 或 POST /v1/fundamentals/sec/history。每行是一个区间（run）：某个数值从 start_date 到 end_date（含首尾交易日）有效。返回与请求 start–end 有重叠的所有区间。")}</p>
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/fundamentals/sec/history" \\
  ${sauth} \\
  --data-urlencode "symbols=AAPL" \\
  --data-urlencode "fields=net_income,total_revenue_3m" \\
  --data-urlencode "start=2026-10-01" \\
  --data-urlencode "end=2026-12-08"`}</pre>
    <pre className="code">{`{
  "schema": "sec_xbrl_fundamentals_history_v1",
  "source": "sec_xbrl",
  "request": { "start": "2026-10-01", "end": "2026-12-08", "symbols": ["AAPL"], "fields": ["total_revenue_3m", "net_income"], "limit": 5000 },
  "row_count": 4, "truncated": false,
  "rows": [
    { "symbol": "AAPL", "sid": "AAPL R735QTJ8XC9X", "field": "net_income",
      "start_date": "2025-11-03", "end_date": "2026-11-02", "value": 112010000000, "filed_date": "2025-10-31" },
    { "symbol": "AAPL", "sid": "AAPL R735QTJ8XC9X", "field": "net_income",
      "start_date": "2026-11-03", "end_date": "2026-12-09", "value": 132175000000, "filed_date": "2026-11-03" }
  ]
}`}</pre>
    <Fields isZh={isZh} rows={[
      ["symbols", "Up to 100 comma-separated tickers. Without symbols, the window must be shorter than seven days (a cross-section).", "最多 100 个逗号分隔的股票代码。不传 symbols 时，日期窗口须短于 7 天（横截面查询）。"],
      ["fields", "Comma-separated field names from the table below; default all 18.", "逗号分隔的字段名，见下表；默认全部 18 个。"],
      ["start / end", "YYYY-MM-DD. end defaults to today and start to 30 days before end.", "YYYY-MM-DD。end 默认今天，start 默认 end 前 30 天。"],
      ["limit", "Rows per request, default 5000, at most 10000. truncated: true means more rows matched; narrow the symbols, fields or dates.", "每次返回行数，默认 5000，最多 10000。truncated 为 true 表示还有更多匹配行，请缩小股票、字段或日期。"],
      ["rows[].sid", "Stable security ID; use it to join across ticker changes.", "稳定的证券 ID；代码变更时用它关联。"],
      ["rows[].symbol / stored_symbol", "symbol is the company's current ticker. stored_symbol appears when the archive keeps an older ticker for the same security (JPM is archived as CMB).", "symbol 为公司当前代码；归档中保存的是同一证券的旧代码时（例如 JPM 归档为 CMB），另给出 stored_symbol。"],
      ["resolved / unresolved", "How each requested symbol was matched to security IDs; unresolved symbols matched nothing.", "每个请求代码匹配到的证券 ID；unresolved 为没有匹配的代码。"],
      ["rows[].start_date / end_date", "First and last session on which the value applies.", "该数值生效的第一个和最后一个交易日。"],
      ["rows[].filed_date", "The SEC filing the value comes from; the value is visible only after this date.", "数值来源的 SEC 申报日期；只在该日期之后可见。"],
    ]} />
    <p>{t("Request current tickers (JPM, META, BRK.B or BRK-B). Current tickers always win over archived ones, so TRV means Travelers even though Citigroup's archived ticker is TRV. A company with several share classes or predecessor securities can return more than one sid for one ticker; keep the sid with each row.", "请使用当前代码查询（如 JPM、META、BRK.B 或 BRK-B）。当前代码优先于归档代码：例如花旗的归档代码是 TRV，但查询 TRV 返回的是 Travelers。有多个股票类别或前身证券的公司，同一代码可能返回多个 sid，请随行保留 sid。")}</p>
    <h3>{t("Fields", "字段")}</h3>
    <Fields isZh={isZh} rows={SEC_FIELD_ROWS} />
    <p>{t("A trailing-twelve-month value is not stored; sum the last four quarterly (_3m) values yourself, keeping each one's filing date.", "不直接提供 TTM（滚动十二个月）数值；如需要，请自行把最近四个单季（_3m）相加，并保留各自的申报日期。")}</p>
    <p>{t("To get a daily panel, expand each run over its sessions. A missing field or date means the filings do not provide it; keep it missing rather than zero.", "需要日度面板时，把每个区间展开到其覆盖的交易日。缺失的字段或日期表示财报未提供，应保持缺失，不要填 0。")}</p>

    <h2 id="sec-coverage" className="display-title">{t("Coverage and validation", "覆盖范围与校验")}</h2>
    <SecUpdate isZh={isZh} />
    <pre className="code">{`curl "https://api.leandata.uk/v1/fundamentals/sec/coverage" \\
  ${sauth}`}</pre>
    <Fields isZh={isZh} rows={[
      ["build.build_id / committed_at / dates", "The current build, when it was committed and its first and last session. Record build_id with saved results.", "当前构建、提交时间及其首末交易日。保存结果时请记录 build_id。"],
      ["totals", "Runs, securities, tickers and the overall date range.", "区间数、证券数、代码数和整体日期范围。"],
      ["by_field", "Runs, securities and date range per field.", "各字段的区间数、证券数和日期范围。"],
      ["validation", "Per-field agreement with Morningstar on index-member sessions from 2018-01-02: exact (within 0.1%), within_1pct, reference_only (Morningstar has a value, SEC does not) and build_only (the reverse).", "各字段与 Morningstar 在 2018-01-02 以来指数成员交易日上的一致率：exact（误差 0.1% 以内）、within_1pct、reference_only（Morningstar 有值、SEC 没有）和 build_only（反之）。"],
    ]} />
    <p>{t("Agreement differs by field: for example net income matches Morningstar exactly on about 95% of cells, cash and equivalents on about 86% and quarterly capital expenditure on about 81%. Read validation for the field you use before treating the two sources as interchangeable.", "各字段一致率不同：例如净利润约 95% 的单元格与 Morningstar 完全一致，现金及等价物约 86%，单季资本开支约 81%。把两个来源当作可互换之前，请先查看所用字段的 validation。")}</p>
    <p>{t("Foreign private issuers that file only 6-K reports carry no SEC financial data and do not appear here, even when they are index members.", "只提交 6-K 的外国私人发行人没有 SEC 财务数据，即使是指数成员也不会出现在这里。")}</p>
    <p>{t("For 401 or 403, check your token and plan; for a temporary 503, retry later — an unavailable archive returns an error, never an empty answer.", "遇到 401 或 403，请检查 token 和套餐；临时 503 请稍后重试——归档不可用时返回错误，不会返回空结果。")}</p>
  </DocContent>;
}

function EventsUpdate({ isZh }) {
  return <div className="callout" data-update-schedule="true">
    <strong>{isZh ? "更新时间：每天纽约时间 06:45 和 18:15 两轮装载。交易暂停（halt）约每 3 分钟抓取一次，并在下一轮装载时进入接口。" : "Updates: the feed is loaded twice daily at 06:45 and 18:15 New York time. Trading halts are polled about every 3 minutes and appear at the next load."}</strong>{" "}
    {isZh ? "以 coverage 接口返回的各来源 latest_capture_at 为准；休市或来源延迟时日期可能不变。" : "Use each source's latest_capture_at from the coverage endpoint as the actual freshness. Dates may stay unchanged on holidays or when a source is delayed."}
  </div>;
}

export function EodhdCustomerBody({ articleId, isZh }) {
  const t = (en, zh) => isZh ? zh : en;
  return <DocContent articleId={articleId} data-no-i18n="true" style={{ maxWidth: 860 }}>
    <h2 id="eodhd-overview" className="display-title">{t("Corporate events", "公司事件")}</h2>
    <Premium isZh={isZh} />
    <EventsUpdate isZh={isZh} />
    <p>{t("One provider-neutral event feed: scheduled earnings, dividends, splits, spin-offs, scheduled and completed mergers, tender deadlines, delisting notices, SEC merger/tender filings and trading halts. Sources are the Nasdaq calendar, broker corporate-action and announcement feeds, SEC EDGAR daily filings, a mechanical news classifier and Nasdaq/NYSE halt feeds.", "统一的公司事件接口：财报日期、分红、拆股、分拆、并购预计完成与已完成、要约截止、退市通知、SEC 并购/要约文件以及交易暂停（halt）。来源包括 Nasdaq 日历、券商公司行动与公告数据、SEC EDGAR 每日文件、新闻规则分类器和 Nasdaq/NYSE 暂停交易数据。")}</p>
    <p>{t("Every record keeps its own clocks: event_date is the action date (ex-date, report date, close date, filing date), first_seen_at is when we captured it and published_at is the source clock when one exists. Revisions are new versions, never overwrites, so as_of gives a point-in-time read.", "每条记录保留自己的时间：event_date 是事件日期（除息日、财报日、完成日、申报日），first_seen_at 是我们首次采集的时间，published_at 是来源自带的时间（如有）。修订以新版本追加，不覆盖旧记录，因此可以用 as_of 做时点（PIT）查询。")}</p>
    <p className="callout">{t("Replaces the EODHD event routes. /v1/events/eodhd/* is frozen at its last capture (2026-10-27) and no longer updates; its history was imported into this feed as source eodhd_legacy.", "本接口取代 EODHD 事件接口。/v1/events/eodhd/* 停留在最后一次采集（2026-10-27），不再更新；其历史已作为 eodhd_legacy 来源导入本接口。")}</p>
    <p><a href={docArticlePath("financial-eodhd", "eodhd-history")}>{t("Find company events →", "查询公司事件 →")}</a>{" · "}<a href={docArticlePath("financial-eodhd", "eodhd-coverage")}>{t("Sources and coverage →", "来源与覆盖 →")}</a>{" · "}<a href={DOC_PATHS.financialMorningstar}>Morningstar</a></p>

    <h2 id="eodhd-history" className="display-title">{t("Find company events", "查询公司事件")}</h2>
    {articleId && <Premium isZh={isZh} />}
    <p>{t("Upcoming events: GET /v1/events/corporate/calendar. start defaults to today and end to 30 days ahead.", "未来事件：GET /v1/events/corporate/calendar，start 默认今天，end 默认 30 天后。")}</p>
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/events/corporate/calendar" \\
  ${auth} \\
  --data-urlencode "types=earnings_scheduled,dividend,split" \\
  --data-urlencode "symbols=ORCL,MSFT"`}</pre>
    <p>{t("History and point-in-time reads: GET /v1/events/corporate/history. start and end filter event_date. as_of (ISO timestamp with timezone) returns only versions known at that time.", "历史与时点查询：GET /v1/events/corporate/history。start、end 筛选 event_date；as_of（带时区的 ISO 时间）只返回当时已知的版本。")}</p>
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/events/corporate/history" \\
  ${auth} \\
  --data-urlencode "symbols=MSFT" \\
  --data-urlencode "start=2026-11-01" \\
  --data-urlencode "end=2026-12-31" \\
  --data-urlencode "as_of=2026-11-15T00:00:00Z"`}</pre>
    <pre className="code">{`{
  "schema": "corporate_events_calendar_v1",
  "count": 1, "truncated": false, "next_offset": null,
  "events": [{
    "symbol": "ORCL", "cik": null,
    "event_type": "earnings_scheduled", "event_date": "2026-12-09", "event_time": null,
    "source": "nasdaq_calendar", "track": "vendor",
    "first_seen_at": "2026-11-20T11:45:16.349532+00:00", "published_at": null,
    "payload_versions": 9, "payload": { "...": "source fields" }
  }]
}`}</pre>
    <p>{t("Parameters (GET query or POST JSON): symbols (comma-separated), types (event types from coverage), track (auto, vendor; default both), start, end, as_of (history only), limit and offset. When truncated is true, repeat the request with offset=next_offset.", "参数（GET 查询串或 POST JSON）：symbols（逗号分隔）、types（事件类型，见 coverage）、track（auto、vendor，默认两者）、start、end、as_of（仅 history）、limit 和 offset。truncated 为 true 时，用 offset=next_offset 继续请求下一页。")}</p>
    <Fields isZh={isZh} rows={[
      ["events[].event_type", "earnings_scheduled, dividend, split, spinoff, merger_scheduled_close, merger_completed, tender_deadline, delisting_notice, delisting_scheduled, index_deletion, merger_proxy_filing, tender_offer_filing, pending_definitive, trading_halt.", "earnings_scheduled、dividend、split、spinoff、merger_scheduled_close、merger_completed、tender_deadline、delisting_notice、delisting_scheduled、index_deletion、merger_proxy_filing、tender_offer_filing、pending_definitive、trading_halt。"],
      ["symbol / cik", "Ticker and SEC CIK when known. Delisted issuers may only carry cik.", "股票代码与 SEC CIK（如有）。已退市公司可能只有 cik。"],
      ["event_date / event_time", "Action date; event_time is BEFORE_MARKET / AFTER_MARKET for earnings or an exact timestamp for halts, when supplied.", "事件日期；event_time 对财报为 BEFORE_MARKET / AFTER_MARKET，对 halt 为精确时间，可能缺失。"],
      ["first_seen_at / published_at", "Our capture time and the source clock. Backfilled rows use the source's public clock and carry payload.reconstructed.", "我们的采集时间与来源时间。回填记录使用来源公开时间，并带 payload.reconstructed 标记。"],
      ["source / track / payload", "Producer, vendor or auto (classifier) track, and the original source fields.", "数据来源、vendor 或 auto（分类器）轨道，以及来源原始字段。"],
      ["payload_versions", "How many versions of this event we have seen; dates can move between captures.", "该事件已观测到的版本数；不同采集之间日期可能变动。"],
    ]} />
    <p>{t("Missing events are unknown, not an all-clear: an empty result does not mean no dividend, deal or halt. Check company announcements when a date matters.", "未收录不代表没有事件：结果为空不表示没有分红、并购或暂停交易。重要日期请核对公司公告。")}</p>

    <h2 id="eodhd-coverage" className="display-title">{t("Sources and coverage", "来源与覆盖范围")}</h2>
    <EventsUpdate isZh={isZh} />
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/events/corporate/coverage" \\
  ${auth}`}</pre>
    <p>{t("sources lists every producer with captures, records, latest_capture_at and latest_complete_capture_at. *_archive sources are the historical backfill (corporate actions, SEC EDGAR, news classifier, NYSE halt history); eodhd_legacy is marked retired_qc with stale_since 2026-10-27. event_types and tracks list the accepted filter values.", "sources 列出每个来源的采集次数、记录数、latest_capture_at 和 latest_complete_capture_at。*_archive 为历史回填（公司行动、SEC EDGAR、新闻分类器、NYSE 暂停交易历史）；eodhd_legacy 标记为 retired_qc，stale_since 2026-10-27。event_types 与 tracks 给出可用的筛选值。")}</p>
    <p>{t("Legacy /v1/events/eodhd/history and /v1/events/eodhd/coverage still answer with their frozen data, but new integrations should use /v1/events/corporate/*. For 401 or 403, check your existing token and Premium validity; for a temporary service error, retry later.", "旧的 /v1/events/eodhd/history 与 /v1/events/eodhd/coverage 仍可返回冻结数据，但新接入请使用 /v1/events/corporate/*。遇到 401 或 403，检查现有 token 和 Premium 有效期；服务暂时出错时稍后重试。")}</p>
  </DocContent>;
}
