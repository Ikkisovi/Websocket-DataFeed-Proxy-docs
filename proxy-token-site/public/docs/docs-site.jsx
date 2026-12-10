import { UniverseCustomerBody, MorningstarCustomerBody, SecCustomerBody, EodhdCustomerBody } from "./customer-financial.jsx";
import PRODUCT_CATALOG from "../product-catalog.json";
import API_CONTRACT from "./public-api-contract.json";
import API_CONTRACT_SOURCE from "./api-contract-source.json";
import React, {
  useCallback as useStatusCallback,
  useEffect as useStatusEffect,
  useRef as useStatusRef,
  useState as useStatusState,
} from "react";
import { DOC_PATHS, NAV_GROUPS, DOC_PAGE_CONFIG, DOC_PAGE_BY_PATH, DOC_ARTICLES, SECTION_ZH_LABELS, getDocSections, docSectionId, docArticlePath, resolveLegacyDocPath } from "./doc-navigation.mjs";
import { DocContent, CodeRail, DocsSearch, TopicLinks, CopyCode, textOf } from "./doc-components.jsx";
import { UsagePage } from "./usage-page.jsx";
import { DataUpdates } from "./data-updates.jsx";

// ── StatusBody component ──
// Fetches live data from /api/status, /api/uptime, /api/latency, /api/incidents.
// Auto-refreshes every 30 s.

function pctUp(arr) {
  if (!arr || arr.length === 0) return "—";
  const good = arr.filter(v => v === 0).length;
  return ((good / arr.length) * 100).toFixed(2);
}

// ── tiny sparkline ──────────────────────────────────────────────────────
function Sparkline({ values, width = 220, height = 44, color = "var(--accent-ink)", fill = "var(--accent-soft)" }) {
  if (!values.length) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const stepX = width / (values.length - 1);
  const points = values.map((v, i) => [i * stepX, height - 4 - ((v - min) / range) * (height - 12)]);
  const path = points.map((p, i) => (i === 0 ? `M${p[0]},${p[1]}` : `L${p[0]},${p[1]}`)).join(" ");
  const area = `${path} L${width},${height} L0,${height} Z`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: "block" }}>
      <path d={area} fill={fill} opacity="0.5"/>
      <path d={path} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round"/>
      <circle cx={points[points.length - 1][0]} cy={points[points.length - 1][1]} r="2.5" fill={color}/>
    </svg>
  );
}

// ── 90-day uptime grid ───────────────────────────────────────────────────
function UptimeGrid({ data }) {
  return (
    <div style={{ display: "flex", gap: 2 }}>
      {data.map((v, i) => (
        <div key={i} title={`${90 - i}d ago · ${v === 0 ? "operational" : v === 1 ? "degraded" : "outage"}`}
          style={{
            flex: 1, height: 32,
            borderRadius: 2,
            background: v === 0 ? "var(--ok)" : v === 1 ? "var(--warn)" : "var(--danger)",
            opacity: v === 0 ? 0.85 : 1,
          }}
        />
      ))}
    </div>
  );
}

// ── stats / quantiles helper ────────────────────────────────────────────
function quantile(arr, q) {
  if (!arr || arr.length === 0) return "—";
  const sorted = [...arr].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined ? Math.round(sorted[base] + rest * (sorted[base + 1] - sorted[base])) : sorted[base];
}

// ── component cards ──────────────────────────────────────────────────────
function ComponentCard({ name, route, status, uptime90, latency24h, unit = "ms", color = "var(--accent-ink)" }) {
  const p50 = quantile(latency24h, 0.5);
  const p95 = quantile(latency24h, 0.95);
  const p99 = quantile(latency24h, 0.99);
  const last30 = uptime90.slice(-30);
  const last7 = uptime90.slice(-7);
  const last1 = uptime90.slice(-1);

  const statusLabel = status === "operational" ? "正常运行" : status === "degraded" ? "性能下降" : status === "loading" ? "加载中…" : "服务中断";
  const statusColor = status === "operational" ? "var(--ok)" : status === "loading" ? "var(--ink-muted)" : status === "degraded" ? "var(--warn)" : "var(--danger)";
  const statusBg    = status === "operational" ? "var(--ok-soft)" : status === "loading" ? "var(--bg-canvas)" : status === "degraded" ? "var(--warn-soft)" : "var(--danger-soft)";

  return (
    <div className="card" style={{ padding: 20 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: 14 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <span style={{
              width: 8, height: 8, borderRadius: "50%",
              background: statusColor,
              boxShadow: `0 0 0 3px ${statusBg}`,
            }}/>
            <h3 style={{ fontFamily: "var(--f-sans)", fontWeight: 500, fontSize: 16, margin: 0, color: "var(--ink-strong)" }}>{name}</h3>
          </div>
          <div style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-muted)", paddingLeft: 16 }}>{route}</div>
        </div>
        <span style={{
          padding: "3px 8px",
          background: statusBg,
          color: statusColor,
          fontFamily: "var(--f-mono)",
          fontSize: 10.5,
          textTransform: "uppercase",
          letterSpacing: ".08em",
          borderRadius: 3,
          fontWeight: 600,
          whiteSpace: "nowrap",
        }}>{statusLabel}</span>
      </div>

      {/* Latency row */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr auto", gap: 16, alignItems: "end", marginBottom: 18, paddingBottom: 14, borderBottom: "1px solid var(--rule)" }}>
        <Stat label="p50" value={p50} unit={unit}/>
        <Stat label="p95" value={p95} unit={unit}/>
        <Stat label="p99" value={p99} unit={unit}/>
        <Sparkline values={latency24h} width={120} height={36} color={color} fill={color === "var(--accent-ink)" ? "var(--accent-soft)" : "oklch(0.95 0.06 295)"}/>
      </div>

      {/* Uptime row */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
        <Stat label="24h uptime" value={pctUp(last1)} unit="%" size="sm"/>
        <Stat label="7d uptime" value={pctUp(last7)} unit="%" size="sm"/>
        <Stat label="30d uptime" value={pctUp(last30)} unit="%" size="sm"/>
      </div>
    </div>
  );
}

function Stat({ label, value, unit, size = "md" }) {
  return (
    <div>
      <div style={{
        fontFamily: "var(--f-mono)",
        fontSize: 10,
        letterSpacing: ".08em",
        textTransform: "uppercase",
        color: "var(--ink-soft)",
        marginBottom: 2,
      }}>{label}</div>
      <div style={{ fontFamily: "var(--f-mono)", color: "var(--ink-strong)" }}>
        <span style={{ fontSize: size === "sm" ? 16 : 20, fontWeight: 500 }}>{value}</span>
        <span style={{ fontSize: 11, color: "var(--ink-muted)", marginLeft: 2 }}>{unit}</span>
      </div>
    </div>
  );
}

// ── multi-series latency chart ──────────────────────────────────────────
function LatencyChart({ range }) {
  const [chartData, setChartData] = useStatusState({ rest: [], rt: [], ws: [] });

  useStatusEffect(() => {
    let cancelled = false;
    fetch(`/api/latency?range=${range}`)
      .then(r => r.json())
      .then(d => {
        if (!cancelled) setChartData({
          rest: (d.rest || []).map(v => v ?? 0),
          rt: (d.rt || []).map(v => v ?? 0),
          ws: (d.ws || []).map(v => v ?? 0),
        });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [range]);

  const restSeries = chartData.rest;
  const rtSeries = chartData.rt;
  const wsSeries = chartData.ws;

  if (restSeries.length === 0 && rtSeries.length === 0 && wsSeries.length === 0) {
    return (
      <div style={{ height: 200, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--ink-soft)", fontFamily: "var(--f-mono)", fontSize: 12 }}>
        Collecting latency data…
      </div>
    );
  }

  const W = 720, H = 200, PAD_L = 44, PAD_R = 12, PAD_T = 16, PAD_B = 28;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const allVals = [...restSeries, ...rtSeries, ...wsSeries].filter(v => v > 0);
  const max = allVals.length > 0 ? Math.max(...allVals) * 1.15 : 100;

  function makePath(series) {
    if (series.length < 2) return "";
    const step = plotW / (series.length - 1);
    return series.map((v, i) => `${i === 0 ? "M" : "L"}${PAD_L + i * step},${PAD_T + plotH - (v / max) * plotH}`).join(" ");
  }

  const gridStep = max <= 20 ? 5 : max <= 100 ? 25 : max <= 500 ? 100 : 250;
  const gridLines = [];
  for (let g = 0; g <= max; g += gridStep) gridLines.push(g);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block" }}>
      {gridLines.map(g => (
        <g key={g}>
          <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH - (g / max) * plotH} y2={PAD_T + plotH - (g / max) * plotH} stroke="var(--rule)" strokeDasharray="2 3"/>
          <text x={PAD_L - 6} y={PAD_T + plotH - (g / max) * plotH + 3} textAnchor="end" fontSize="9" fontFamily="var(--f-mono)" fill="var(--ink-soft)">{g}ms</text>
        </g>
      ))}
      <line x1={PAD_L} x2={W - PAD_R} y1={PAD_T + plotH} y2={PAD_T + plotH} stroke="var(--rule-strong)"/>
      {[0, 0.25, 0.5, 0.75, 1].map(p => {
        const x = PAD_L + plotW * p;
        const label = range === "24h" ? `${Math.round(p * 24)}h` : range === "7d" ? `${Math.round(p * 7)}d` : `${Math.round(p * 30)}d`;
        return (
          <g key={p}>
            <line x1={x} x2={x} y1={PAD_T + plotH} y2={PAD_T + plotH + 3} stroke="var(--rule-strong)"/>
            <text x={x} y={PAD_T + plotH + 14} textAnchor="middle" fontSize="9" fontFamily="var(--f-mono)" fill="var(--ink-soft)">−{label}</text>
          </g>
        );
      })}
      <path d={makePath(restSeries)} fill="none" stroke="var(--accent-ink)" strokeWidth="1.5"/>
      <path d={makePath(rtSeries)} fill="none" stroke="oklch(0.65 0.18 160)" strokeWidth="1.5"/>
      <path d={makePath(wsSeries)} fill="none" stroke="oklch(0.55 0.16 295)" strokeWidth="1.5"/>
    </svg>
  );
}

// ── data hook (live) ──────────────────────────────────────────────────
const EMPTY_STATUS = {
  rest: { name: "Historical REST API", route: "https://api.leandata.uk", status: "loading", uptime90: [], latency24h: [] },
  rt:   { name: "Realtime REST API", route: "https://rt-api.leandata.uk", status: "loading", uptime90: [], latency24h: [] },
  ws:   { name: "WebSocket stream", route: "wss://leandata.uk/stream/*", status: "loading", uptime90: [], latency24h: [] },
  incidents: [],
  timestamp: null,
};

function uptimePctToGrid(pcts) {
  return (pcts || []).map(p => p >= 99.9 ? 0 : p >= 95 ? 1 : 2);
}

function useStatusData() {
  const [data, setData] = useStatusState(EMPTY_STATUS);

  const fetchAll = useStatusCallback(async () => {
    try {
      const [statusRes, uptimeRes, latencyRes, incidentsRes] = await Promise.all([
        fetch("/api/status").then(r => r.json()),
        fetch("/api/uptime").then(r => r.json()),
        fetch("/api/latency?range=24h").then(r => r.json()),
        fetch("/api/incidents").then(r => r.json()),
      ]);
      const filterNull = arr => (arr || []).filter(v => v !== null);
      const mapComponent = (key) => ({
        name: EMPTY_STATUS[key]?.name || statusRes.components[key]?.name || key,
        route: EMPTY_STATUS[key]?.route || "",
        status: statusRes.components[key]?.status || "loading",
        uptime90: uptimePctToGrid(uptimeRes[key]),
        latency24h: filterNull(latencyRes[key]),
      });
      setData({
        rest: mapComponent("rest"),
        rt: mapComponent("rt"),
        ws: mapComponent("ws"),
        incidents: (incidentsRes.incidents || []).map(inc => ({
          ...inc,
          date: inc.date ? inc.date.slice(0, 10) : "",
        })),
        timestamp: statusRes.timestamp,
      });
    } catch (e) {
      console.error("Status fetch error:", e);
    }
  }, []);

  useStatusEffect(() => {
    fetchAll();
    const id = setInterval(fetchAll, 30000);
    return () => clearInterval(id);
  }, [fetchAll]);

  return data;
}

function SeverityChip({ s }) {
  const map = {
    minor:    { bg: "var(--warn-soft)",   fg: "var(--warn)",   label: "Minor" },
    major:    { bg: "var(--danger-soft)", fg: "var(--danger)", label: "Major" },
    resolved: { bg: "var(--ok-soft)",     fg: "var(--ok)",     label: "Resolved" },
  };
  const m = map[s] || map.minor;
  return (
    <span style={{
      padding: "2px 7px",
      background: m.bg,
      color: m.fg,
      fontFamily: "var(--f-mono)",
      fontSize: 10,
      textTransform: "uppercase",
      letterSpacing: ".08em",
      borderRadius: 3,
      fontWeight: 600,
    }}>{m.label}</span>
  );
}

// ── main component ──────────────────────────────────────────────────────
function StatusBody() {
  const data = useStatusData();
  const [range, setRange] = useStatusState("24h");

  const isLoading = data.rest.status === "loading" || data.rt.status === "loading" || data.ws.status === "loading";
  const allOp = data.rest.status === "operational" && data.rt.status === "operational" && data.ws.status === "operational";
  const anyOutage = data.rest.status === "outage" || data.rt.status === "outage" || data.ws.status === "outage";
  const overall = isLoading ? "loading" : allOp ? "operational" : anyOutage ? "outage" : "degraded";

  const overallLabel = overall === "loading" ? "Checking systems…" : overall === "operational" ? "Connectivity probes passing" : overall === "outage" ? "Service disruption" : "Partial degradation";
  const overallColor = overall === "loading" ? "var(--ink-muted)" : overall === "operational" ? "var(--ok)" : overall === "outage" ? "var(--danger)" : "var(--warn)";
  const overallBg    = overall === "loading" ? "var(--bg-canvas)" : overall === "operational" ? "var(--ok-soft)" : overall === "outage" ? "var(--danger-soft)" : "var(--warn-soft)";

  const lastUpdated = data.timestamp
    ? data.timestamp.replace("T", " ").slice(0, 16) + " UTC"
    : "loading…";

  return (
    <div>
      {/* ── Overview ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>System</div>
      <h2 id="overview" className="display-title" style={{ fontSize: 38, margin: "0 0 8px" }}>Status</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 24px" }}>
        Live health of the historical REST API, realtime REST API, and secure WebSocket stream on the public leandata.uk domains.
        These probes measure connectivity, not the freshness, completeness or availability of every data endpoint. Inspect source timestamps and request errors when validating data. Unknown latency is shown as a dash, not zero.
        <br/>此页探针反映连通性，不证明每个数据接口的新鲜度、完整性或可用性；请结合来源时间和请求错误判断。没有观测时显示短横线，不显示零延迟。
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>这里展示 leandata.uk 公共域名下历史 REST、实时 REST 与安全 WebSocket 的健康状态。可用性按分钟采样，延迟分位数按 60 分钟滚动窗口计算。</span>
      </p>

      {/* Hero status banner */}
      <div className="card" style={{
        padding: "18px 20px",
        marginBottom: 32,
        borderLeft: `3px solid ${overallColor}`,
        display: "flex",
        alignItems: "center",
        gap: 16,
      }}>
        <span style={{
          width: 12, height: 12, borderRadius: "50%",
          background: overallColor,
          boxShadow: `0 0 0 4px ${overallBg}`,
        }}/>
        <div style={{ flex: 1 }}>
          <div className="display-title" style={{ fontSize: 22, color: "var(--ink-strong)" }}>{overallLabel}</div>
          <div style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-muted)", marginTop: 2 }}>
            Last updated · {lastUpdated} · refreshes every 30 s
          </div>
        </div>
        <button className="btn" style={{ fontSize: 12, padding: "6px 12px" }} onClick={() => window.location.reload()}>
          ↻ Refresh
        </button>
      </div>

      {/* ── Components ── */}
      <h2 id="components" className="display-title" style={{ fontSize: 28, margin: "0 0 16px" }}>Components</h2>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16, marginBottom: 40 }}>
        <ComponentCard {...data.rest} unit="ms" color="var(--accent-ink)"/>
        <ComponentCard {...data.rt} unit="ms" color="oklch(0.65 0.18 160)"/>
        <ComponentCard {...data.ws} unit="ms" color="oklch(0.55 0.16 295)"/>
      </div>

      {/* ── Latency chart ── */}
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 14 }}>
        <h2 id="latency" className="display-title" style={{ fontSize: 28, margin: 0 }}>Latency</h2>
        <div style={{ display: "flex", gap: 0, border: "1px solid var(--rule-strong)", borderRadius: 6, overflow: "hidden", fontFamily: "var(--f-mono)" }}>
          {["24h", "7d", "30d"].map(r => (
            <button
              key={r}
              onClick={() => setRange(r)}
              style={{
                padding: "6px 12px",
                fontSize: 11,
                fontFamily: "inherit",
                border: "none",
                background: range === r ? "var(--ink-strong)" : "transparent",
                color: range === r ? "var(--ink-inverse)" : "var(--ink-muted)",
                cursor: "pointer",
              }}
            >{r}</button>
          ))}
        </div>
      </div>
      <div className="card" style={{ padding: 20, marginBottom: 8 }}>
        <div style={{ display: "flex", gap: 16, marginBottom: 8, fontSize: 12 }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--ink-muted)" }}>
            <span style={{ width: 12, height: 2, background: "var(--accent-ink)" }}/> REST API
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--ink-muted)" }}>
            <span style={{ width: 12, height: 2, background: "oklch(0.65 0.18 160)" }}/> RT API
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--ink-muted)" }}>
            <span style={{ width: 12, height: 2, background: "oklch(0.55 0.16 295)" }}/> WebSocket
          </span>
          <span style={{ flex: 1 }}/>
          <span style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>
            {range} · ms · client → response
          </span>
        </div>
        <LatencyChart range={range}/>
      </div>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        REST latency includes public TLS routing, cache or upstream resolution, and server processing.
        WebSocket latency is the auth-response round-trip after socket open; message delivery has near-zero added latency once the stream is warm.
      </p>

      {/* ── Uptime grid ── */}
      <h2 id="uptime" className="display-title" style={{ fontSize: 28, margin: "0 0 16px" }}>90-day uptime</h2>
      <div className="card" style={{ padding: 20, marginBottom: 12 }}>
        <UptimeBlock label="REST API" data={data.rest.uptime90} />
        <hr style={{ border: 0, borderTop: "1px solid var(--rule)", margin: "18px 0" }}/>
        <UptimeBlock label="WebSocket stream" data={data.ws.uptime90} />
      </div>
      <div style={{ display: "flex", gap: 18, fontSize: 11, color: "var(--ink-muted)", marginBottom: 40, fontFamily: "var(--f-mono)" }}>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 10, height: 10, background: "var(--ok)", borderRadius: 2 }}/> operational
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 10, height: 10, background: "var(--warn)", borderRadius: 2 }}/> degraded
        </span>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 10, height: 10, background: "var(--danger)", borderRadius: 2 }}/> outage
        </span>
      </div>

      {/* ── Incidents ── */}
      <h2 id="incidents" className="display-title" style={{ fontSize: 28, margin: "0 0 16px" }}>Recent incidents</h2>
      {data.incidents.length === 0 ? (
        <p style={{ color: "var(--ink-soft)", fontFamily: "var(--f-mono)", fontSize: 12 }}>No incidents recorded.</p>
      ) : (
        <div style={{ borderTop: "1px solid var(--rule)" }}>
          {data.incidents.map((inc, i) => (
            <div key={inc.id || i} style={{ padding: "16px 0", borderBottom: "1px solid var(--rule)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
                <span style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>{inc.date}</span>
                <span style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-muted)" }}>·</span>
                <span style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-muted)" }}>{inc.component}</span>
                <span style={{ flex: 1 }}/>
                {inc.duration && <span style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>{inc.duration}</span>}
                <SeverityChip s={inc.severity}/>
              </div>
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-strong)", marginBottom: 4 }}>{inc.title}</div>
              {inc.summary && <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: 0, lineHeight: 1.55 }}>{inc.summary}</p>}
            </div>
          ))}
        </div>
      )}

      {/* ── Methodology ── */}
      <h2 id="methodology" className="display-title" style={{ fontSize: 28, margin: "40px 0 12px" }}>Methodology</h2>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Probes run on-demand from the token portal when the status page is viewed, and sample on each page refresh (every 30 s).
        REST checks use the service health endpoints; WebSocket checks use the public <code className="ic">wss://leandata.uk/stream</code> route.
        Uptime is the fraction of probes that returned success within the timeout window, aggregated daily over 90 days.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>
          探针在状态页浏览时按需运行，每 30 秒自动刷新。REST 检查服务健康端点，WS 检查公开安全 WebSocket 路由。可用性按天聚合，展示 90 天。
        </span>
      </p>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 48px" }}>
        SLO: REST p95 ≤ 250 ms · WS auth ≤ 50 ms · monthly uptime ≥ 99.9 %.
      </p>
    </div>
  );
}

function UptimeBlock({ label, data }) {
  const pct = pctUp(data);
  const num = parseFloat(pct);
  const color = num >= 99.9 ? "var(--ok)" : num >= 99 ? "var(--warn)" : "var(--danger)";
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
        <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-strong)" }}>{label}</div>
        <div style={{ display: "flex", alignItems: "baseline", gap: 4 }}>
          <span style={{ fontFamily: "var(--f-mono)", fontSize: 18, fontWeight: 500, color }}>{pct}</span>
          <span style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-muted)" }}>% uptime · 90 days</span>
        </div>
      </div>
      <UptimeGrid data={data}/>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, fontFamily: "var(--f-mono)", fontSize: 10, color: "var(--ink-soft)" }}>
        <span>90 days ago</span>
        <span>today</span>
      </div>
    </div>
  );
}


// ── DocsSite component ──

// DocsSite.jsx — Public Docs Site redesign
// Top bar · hero · tabs (Proxy API / WS usage — Reports removed) · 3-col docs layout

const { useState } = React;

function DocsTopbar({ active = "proxy", onMenu, menuOpen }) {
  const isZh = useCurrentLanguage() === "zh";
  const Toggle = window.LanguageToggle;
  return (
    <header className="topbar docs-topbar">
      <button type="button" className="docs-menu-button" onClick={onMenu} aria-expanded={menuOpen} aria-controls="docs-navigation" aria-label="Toggle documentation navigation">☰</button>
      <a className="brand" href="/"><span className="dot" /><strong>LeanData</strong><span className="docs-brand-caption">Docs</span></a>
      <DocsSearch isZh={isZh} />
      <div className="meta">
        <a href="/research-data">{isZh ? "研究数据与报告" : "Research & Data"}</a>
        <a href="/reports/factor-stats/">{isZh ? "因子字典" : "Factor Dictionary"}</a>
        {Toggle ? <Toggle /> : null}
        <a href="/" className="btn ghost">{isZh ? "获取 Token" : "Get a token"} ↗</a>
      </div>
    </header>
  );
}

function normalizeDocsPath(pathname) {
  if (pathname === "/docs" || pathname === "/docs/index.html") return DOC_PATHS.home;
  if (pathname.endsWith("/index.html")) return pathname.slice(0, -"index.html".length);
  return pathname.endsWith("/") ? pathname : pathname + "/";
}

function DocsHome() {
  const isZh = useCurrentLanguage() === "zh";
  return (
    <div style={{ maxWidth: 980, margin: "0 auto" }}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>{isZh ? "Lean Data 开发者文档" : "Lean Data developer documentation"}</div>
      <h2 className="display-title" style={{ fontSize: 44, margin: "0 0 12px" }}>{isZh ? "选择文档主题" : "Choose a documentation topic"}</h2>
      <p style={{ color: "var(--ink-muted)", fontSize: 15, lineHeight: 1.7, margin: "0 0 26px" }}>
        {isZh ? "查找接口、了解参数，并复制请求示例。使用一个统一 Token 访问行情、财务数据和实时数据流。" : "Find an endpoint, explore its parameters, and copy a request example. Access market data, fundamentals, and realtime streams with one unified token."}
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 16 }}>
        {NAV_GROUPS.map((group) => (
          <section key={group.key} className="card" style={{ padding: 18 }}>
            <h3 style={{ margin: "0 0 12px", fontSize: 19 }}>{isZh ? group.label : group.en}</h3>
            <div style={{ display: "grid", gap: 8 }}>
              {group.items.map((item) => (
                <a key={item.href} href={item.href} style={{ textDecoration: "none", padding: "9px 10px", borderRadius: 7, border: "1px solid var(--rule)", background: "var(--bg-paper)" }}>
                  <strong style={{ display: "block", color: "var(--ink-strong)", fontSize: 13 }}>{isZh ? item.label : item.en}</strong>
                  <span style={{ color: "var(--ink-soft)", fontFamily: "var(--f-mono)", fontSize: 11 }}>{item.desc}</span>
                  {item.update && <span data-update-schedule="true" style={{ display: "block", marginTop: 5, color: "var(--accent-ink)", fontSize: 12 }}>{isZh ? item.update.zh : item.update.en}</span>}
                </a>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function DocsSite({ initialTab = "proxy", hideTopbar = false } = {}) {
  const pathname = typeof window === "undefined" ? DOC_PATHS.home : normalizeDocsPath(window.location.pathname);
  const article = DOC_ARTICLES[pathname];
  const fallbackPage = initialTab === "fmp" ? "financial" : initialTab === "ws" ? "websocket" : "home";
  const page = article?.page || DOC_PAGE_BY_PATH[pathname] || (hideTopbar ? fallbackPage : "home");
  const config = DOC_PAGE_CONFIG[page];
  const tab = config.tab;
  const isZh = useCurrentLanguage() === "zh";
  const [menuOpen, setMenuOpen] = React.useState(false);
  const mainRef = React.useRef(null);
  React.useEffect(() => {
    const closeMenu = event => { if (event.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", closeMenu);
    return () => window.removeEventListener("keydown", closeMenu);
  }, []);
  const referencePage = ["proxy", "ws", "fmp-fundamentals", "morningstar", "sec", "eodhd", "universe"].includes(tab);
  const topic = NAV_GROUPS.flatMap(group => group.items).find(item => item.href === config.path);
  const title = article ? (isZh ? SECTION_ZH_LABELS[article.label] || article.label : article.label) : topic ? (isZh ? topic.label : topic.en) : "Documentation";

  React.useEffect(() => {
    if (hideTopbar || article) return;
    let hash;
    try { hash = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
    const target = resolveLegacyDocPath(pathname, hash);
    if (target && target !== pathname) window.location.replace(target + `#${encodeURIComponent(hash)}`);
  }, [pathname, page, hideTopbar, article]);

  React.useEffect(() => {
    const scrollToHash = () => {
      let id;
      try { id = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
      if (id) window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView?.({ block: "start" }));
    };
    scrollToHash();
    window.addEventListener("hashchange", scrollToHash);
    return () => window.removeEventListener("hashchange", scrollToHash);
  }, [page]);

  const bodyProps = { focus: config.focus, articleId: article?.id };
  const sourceOverview = article && ["fmp-snapshot-boundary", "fmp-future-data-families"].includes(article.id);
  const content = page === "home" ? <DocsHome />
    : sourceOverview || page === "financial" ? <FmpDataOverview articleId={article?.id} />
    : config.tab === "proxy" ? <ProxyApiBody {...bodyProps} />
    : config.tab === "fmp-fundamentals" ? <FmpFundamentalsBody {...bodyProps} />
    : config.tab === "universe" ? <UniverseCustomerBody articleId={article?.id} isZh={isZh} />
    : config.tab === "eodhd" ? <EodhdCustomerBody articleId={article?.id} isZh={isZh} />
    : config.tab === "morningstar" ? <MorningstarCustomerBody articleId={article?.id} isZh={isZh} />
    : config.tab === "sec" ? <SecCustomerBody articleId={article?.id} isZh={isZh} />
    : page === "bulk" ? <BulkOrderBody />
    : config.tab === "ws" ? <WsUsageBody {...bodyProps} />
    : page === "schedule" ? <DataUpdates isZh={isZh} />
    : page === "usage" ? <UsagePage /> : <StatusBody />;

  return (
    <div className={`proxy-app docs-reference${hideTopbar ? " docs-embedded" : ""}`}>
      {!hideTopbar && <div className="docs-header">
        <DocsTopbar active={tab} onMenu={() => setMenuOpen(open => !open)} menuOpen={menuOpen} />
        <nav className="docs-category-bar" aria-label="Documentation categories">
          <a href={DOC_PATHS.home} aria-current={page === "home" ? "page" : undefined}>{isZh ? "文档首页" : "Documentation"}</a>
          {NAV_GROUPS.map(group => (
            <div key={group.key} className="docs-cat-group">
              <a href={group.items[0].href} aria-current={group.match.includes(tab) ? "page" : undefined}>{isZh ? group.label : group.en}</a>
              <div className="docs-cat-panel" role="menu" aria-label={isZh ? group.label : group.en}>
                {group.items.map(item => (
                  <a key={item.href} href={item.href} role="menuitem">
                    <strong>{isZh ? item.label : item.en}</strong>
                    <small>{item.desc}</small>
                  </a>
                ))}
              </div>
            </div>
          ))}
          <a href="/alternative-data/">{isZh ? "另类数据" : "Alternative data"}</a>
        </nav>
      </div>}
      <div className={`docs-content-grid docs-reference-grid${referencePage ? " has-code-rail" : " no-nav"}${menuOpen ? " menu-open" : ""}`}>
        {referencePage && <div id="docs-navigation" className="docs-navigation" role="navigation" aria-label="Documentation navigation">
          <TopicLinks page={page} isZh={isZh}><SideNav tab={tab} page={page} /></TopicLinks>
        </div>}
        <main ref={mainRef} className={`docs-main${article ? " docs-article" : ""}${tab === "bulk" ? " bulk-main" : ""}`}>
          {page !== "home" && <nav className="docs-breadcrumb" aria-label="Breadcrumb">
            <a href={DOC_PATHS.home}>{isZh ? "文档" : "Docs"}</a><span>/</span>
            <a href={config.path}>{isZh ? topic?.label : topic?.en}</a>
            {article && <><span>/</span><span aria-current="page">{title}</span></>}
          </nav>}
          {article && <div className="doc-article-heading"><div>{article.group}</div><h1>{title}</h1></div>}
          {content}
        </main>
        {referencePage && <CodeRail page={page} articleId={article?.id} mainRef={mainRef} />}
      </div>
    </div>
  );
}

function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function SideNav({ tab, page }) {
  const article = DOC_ARTICLES[normalizeDocsPath(window.location.pathname)];
  const activeId = article?.id || "";
  const [query, setQuery] = React.useState("");
  const [expanded, setExpanded] = React.useState({});
  React.useEffect(() => { setQuery(""); setExpanded({}); }, [tab, page]);
  React.useLayoutEffect(() => {
    const navigation = document.getElementById("docs-navigation");
    const active = navigation?.querySelector('.doc-leaf[aria-current="page"]');
    if (active) navigation.scrollTop += active.getBoundingClientRect().top - navigation.getBoundingClientRect().top - 80;
  }, [activeId]);

  const toggle = (title, open) => setExpanded(prev => ({ ...prev, [title]: !open }));

  // Filter groups/items by search query. A group survives when its title,
  // one of its items, or one of its children matches; matching forces expand.
  const q = query.trim().toLowerCase();
  const filterSection = (sec) => {
    if (!q) return sec;
    const items = (sec.items || []).filter((it) => (it + " " + (SECTION_ZH_LABELS[it] || "")).toLowerCase().includes(q));
    const children = (sec.children || []).map(filterSection).filter((c) => c);
    if ((sec.title + " " + (SECTION_ZH_LABELS[sec.title] || "")).toLowerCase().includes(q)) return sec;
    if (items.length === 0 && children.length === 0) return null;
    return { ...sec, items, children: children.length > 0 ? children : undefined };
  };
  const visibleSections = (tabSections) => tabSections.map(filterSection).filter((sec) => sec);

  const scopedSections = getDocSections(tab, page);
  function Chevron({ open }) {
    return (
      <svg width="10" height="10" viewBox="0 0 10 10" style={{ transition: 'transform 0.2s', transform: open ? 'rotate(90deg)' : 'rotate(0deg)', marginLeft: 'auto', opacity: 0.5 }}>
        <path d="M3 1 L7 5 L3 9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    );
  }

  function Section({ s, depth = 0, defaultOpen = false, forceOpen = false }) {
    const lang = useCurrentLanguage();
    const isZh = lang === "zh";
    const hasChildren = s.children && s.children.length > 0;
    const hasItems    = s.items && s.items.length > 0;
    const isParent    = hasChildren || hasItems;
    const containsActive = section => (section.items || []).some(label => docSectionId(tab, label) === activeId) || (section.children || []).some(containsActive);
    const isOpen = forceOpen || (expanded[s.title] ?? (defaultOpen || containsActive(s)));
    const isMono      = s.title.includes("endpoints") || s.title === "Messages";

    const BASE_PAD    = 10;
    const INDENT_STEP = 20;
    const indent      = BASE_PAD + depth * INDENT_STEP;

    // Map sidebar labels to actual document IDs
    const getId = label => docSectionId(tab, label);

    return (
      <div style={{ marginBottom: hasChildren ? 0 : 8 }}>
        {/* ── header row (chevron right-aligned like the reference) ── */}
        <button type="button" className="doc-nav-section" aria-expanded={isOpen}
          onClick={() => isParent && toggle(s.title, isOpen)}
          style={{
            display: "flex", alignItems: "center",
            padding: "5px 10px 5px " + indent,
            cursor: isParent ? "pointer" : "default",
            color: depth === 0 ? "var(--ink-strong)" : "var(--ink-soft)",
            fontSize: 11,
            fontWeight: depth === 0 ? 700 : 600,
            letterSpacing: "0.06em",
            textTransform: "uppercase",
            userSelect: "none",
          }}
        >
          <span style={{ flex: 1 }}>{isZh ? (SECTION_ZH_LABELS[s.title] ? `${SECTION_ZH_LABELS[s.title]}` : s.title) : s.title}</span>
          {isParent && <Chevron open={isOpen} />}
        </button>

        {/* ── children + guide lines ── */}
        {isOpen && (
          <>
            {/* vertical guide line for this group */}
            {isParent && (
              <div style={{
                position: "relative",
                marginLeft: indent + 8,
                paddingLeft: 12,
                borderLeft: "1px solid var(--rule)",
              }}>
                {/* leaf items */}
                {hasItems && (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    {s.items.map((it, j) => (
                      <li key={j}>
                        <a href={docArticlePath(page, getId(it))} aria-current={activeId === getId(it) ? "page" : undefined} className={activeId === getId(it) ? "doc-leaf active" : "doc-leaf"} style={{
                          textDecoration: "none", display: "block",
                          padding: "3px 0",
                          color: activeId === getId(it) ? "var(--ink-strong)" : "var(--ink-muted)",
                          fontWeight: activeId === getId(it) ? 500 : 400,
                          fontFamily: isMono ? "var(--f-mono)" : "var(--f-sans)",
                          fontSize: isMono ? 12 : 13,
                        }}>{isZh && SECTION_ZH_LABELS[it] ? `${SECTION_ZH_LABELS[it]}` : it}</a>
                      </li>
                    ))}
                  </ul>
                )}

                {/* nested sub-sections */}
                {hasChildren && s.children.map((child, k) => (
                  <Section key={k} s={child} depth={depth + 1} defaultOpen={k === 0} forceOpen={forceOpen} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <nav className="docs-sidenav" style={{
      padding: "8px 0 32px 24px",
      borderRight: "1px solid var(--rule)",
      background: "var(--bg-canvas)",
      fontSize: 13
    }}>
      <div style={{ padding: "12px 16px 12px 8px", position: "sticky", top: 0, background: "var(--bg-canvas)", zIndex: 2 }}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索接口… / filter"
          style={{
            width: "100%", fontFamily: "var(--f-mono)", fontSize: 12,
            padding: "7px 10px", borderRadius: 6, boxSizing: "border-box",
            border: "1px solid var(--rule-strong)", background: "var(--bg-paper)",
            color: "var(--ink-strong)", outline: "none",
          }}
        />
        {q && (
          <div style={{ marginTop: 6, fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>
            {visibleSections(scopedSections).length} groups match
          </div>
        )}
      </div>
      {visibleSections(scopedSections).length === 0 && (
        <div style={{ padding: "8px 16px 8px 8px", fontSize: 12, color: "var(--ink-soft)" }}>无匹配 · no match</div>
      )}
      {visibleSections(scopedSections).map((s, i) => <Section key={i} s={s} defaultOpen={i === 0} forceOpen={!!q} />)}
    </nav>
  );
}

const REST_BASE  = "https://api.leandata.uk";
const RT_BASE    = "https://rt-api.leandata.uk";
const TOKEN_BASE = "https://leandata.uk";
const WS_BASE = "wss://leandata.uk";

function useCurrentLanguage() {
  const [lang, setLang] = React.useState(() => {
    try {
      return localStorage.getItem("leandata.language") || "zh";
    } catch {
      return "zh";
    }
  });
  React.useEffect(() => {
    const handler = (e) => {
      try {
        setLang(e?.detail?.language || localStorage.getItem("leandata.language") || "zh");
      } catch {}
    };
    window.addEventListener("leandata:languagechange", handler);
    return () => window.removeEventListener("leandata:languagechange", handler);
  }, []);
  return lang;
}

function Bilingual({ en, zh }) {
  const lang = useCurrentLanguage();
  return <>{lang === "zh" ? zh : en}</>;
}

function OptionsHistorySunset({ isZh, style }) {
  return <div className="callout" data-options-history-continued="2026-12-10" style={{ marginBottom: 18, ...style }}>
    <strong>{isZh ? "期权历史接口继续提供：12 月 4 日公布的 2026-12-31 下线计划已取消。" : "Options history stays available: the 2026-12-31 retirement announced on December 4 is cancelled."}</strong>{" "}
    {isZh
      ? "数据源升级：逐笔粒度，历史从 2016-01-01 起，新增逐笔成交、成交+报价、一阶 Greeks、隐含波动率和日终 Greeks。"
      : "The data source is upgraded: tick level from 2016-01-01, with new trade, trade+quote, first-order Greeks, implied volatility and end-of-day Greeks endpoints."}
  </div>;
}

function DocDesc({ en, zh, style }) {
  const lang = useCurrentLanguage();
  const isZh = lang === "zh";
  return (
    <p style={{ fontSize: 15, color: "var(--ink-base)", margin: "0 0 12px", lineHeight: 1.65, ...style }}>
      {isZh ? (zh || en) : (en || zh)}
      {isZh && en && zh && <><br/><span style={{ color: "var(--ink-soft)", fontSize: 12.5 }}>{en}</span></>}
      {!isZh && zh && en && <><br/><span style={{ color: "var(--ink-soft)", fontSize: 12.5 }}>{zh}</span></>}
    </p>
  );
}

const PROVIDER_LOGOS = {
  fmp: "/assets/providers/fmp-data.png",
  morningstar: "/assets/providers/morningstar.png",
  alpaca: "/assets/providers/alpaca.png",
};

function BrainStatus({ snapshot = false } = {}) {
  return <div className="provider-note" data-brain-status={snapshot ? "paid-included" : "planned"}>
    <DocDesc
      en={snapshot ? "Universe snapshots are included at no extra cost with an active paid subscription. Use your existing LeanData token. Other Brain score and coverage APIs remain planned." : "Planned API — this operation is not yet available. Universe snapshots are already available with an active paid subscription."}
      zh={snapshot ? "时点股票池接口已开放，付费用户免费使用，无需单独购买，使用现有 LeanData Token 即可。其他 Brain 评分和覆盖接口仍在规划中。" : "此接口仍在规划中，尚未开放调用。时点股票池接口已向付费用户免费开放。"}
    />
    <a href="https://braincompany.co/bsr.html" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-ink)" }}><Bilingual en="Brain official product page ↗" zh="Brain 官方产品页 ↗" /></a>
    {" · "}
    <a href="https://www.braincompany.co/assets/files/BSR_summary.pdf" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent-ink)" }}><Bilingual en="Brain US stock ranking factsheet ↗" zh="Brain 美股排名说明书 ↗" /></a>
  </div>;
}

function ProviderMotif() {
  const bars = [34, 58, 44, 78, 62, 96, 70, 52, 84, 66, 40, 74, 56, 90, 48];
  return (
    <svg viewBox="0 0 160 110" width="100%" height="100%" aria-hidden="true" role="presentation">
      {bars.map((h, i) => (
        <rect key={i} x={8 + i * 10} y={100 - h} width={6} rx={3} height={h} fill="var(--provider-accent, var(--accent))" opacity={0.35 + (h / 100) * 0.6} />
      ))}
    </svg>
  );
}

function ProviderHero({ id, provider, eyebrow, title, zhTitle, en, zh, chips = [], alt, logo }) {
  const logoSrc = logo === undefined ? PROVIDER_LOGOS[provider] : logo;
  const isZh = useCurrentLanguage() === "zh";
  return (
    <section id={id} className={`provider-hero ${provider}`}>
      <div className="provider-hero-copy">
        <div className="eyebrow">{eyebrow}</div>
        <h2 className="provider-hero-title">{isZh ? zhTitle : title}</h2>
        <p className="provider-hero-subtitle">
          {isZh ? zh : en}
        </p>
        <div className="provider-chip-row">
          {chips.map((chip) => <span className="provider-chip" key={chip}>{chip}</span>)}
        </div>
      </div>
      <div className="provider-logo-frame">
        {logoSrc ? (
          <img src={logoSrc} alt={alt || `${title} logo`} loading="eager" />
        ) : (
          <ProviderMotif />
        )}
      </div>
    </section>
  );
}

function ProviderStats({ items }) {
  return (
    <div className="provider-stat-grid">
      {items.map(([value, en, zh]) => (
        <div className="provider-stat" key={`${value}-${en}`}>
          <strong>{value}</strong>
          <span><Bilingual en={en} zh={zh} /></span>
        </div>
      ))}
    </div>
  );
}

function ProviderFeatures({ items }) {
  return (
    <div className="provider-feature-grid">
      {items.map(([title, en, zh]) => (
        <div className="provider-feature" key={title}>
          <h4>{title}</h4>
          <p><Bilingual en={en} zh={zh} /></p>
        </div>
      ))}
    </div>
  );
}

function ProviderFlow({ items }) {
  return (
    <div className="provider-flow">
      {items.map(([title, en, zh]) => (
        <div className="provider-flow-step" key={title}>
          <strong>{title}</strong>
          <span><Bilingual en={en} zh={zh} /></span>
        </div>
      ))}
    </div>
  );
}

function BilingualDataTable({ columns, rows, style }) {
  const isZh = useCurrentLanguage() === "zh";
  return (
    <table className="tbl card" style={{ overflow: "hidden", width: "100%", marginBottom: 22, ...style }}>
      <thead><tr>{columns.map(([en, zh]) => <th key={en}>{isZh ? zh : en}</th>)}</tr></thead>
      <tbody>{rows.map((row, rowIndex) => (
        <tr key={rowIndex}>{row.map((cell, cellIndex) => {
          const value = Array.isArray(cell) ? (isZh ? cell[1] : cell[0]) : cell;
          return <td key={cellIndex} style={cellIndex === 0 ? { fontFamily: "var(--f-mono)", fontSize: 11.5, color: "var(--ink-strong)" } : { fontSize: 12.5 }}>{value}</td>;
        })}</tr>
      ))}</tbody>
    </table>
  );
}

function PublicApiContract() {
  const contract = API_CONTRACT;
  return <>
    <h2 id="api-contract" className="display-title" style={{ fontSize: 28 }}>API contract / 接口契约</h2>
    <p>Version <code>{contract.version}</code>. <a href="https://api.leandata.uk/v1/api/contract">Live API contract (JSON)</a> · <a href="/docs/public-api-contract.json">Documentation contract (JSON)</a></p>
    <p>{contract.scope}<br/>本目录覆盖 OI、合约发现、财务归档及通用交付契约；其他接口见对应文档。未列入不代表未实现，available 也不保证特定日期有数据。</p>
    <p>Backend source <code>{API_CONTRACT_SOURCE.source_commit.slice(0, 12)}</code> · SHA256 <code style={{ overflowWrap: "anywhere" }}>{API_CONTRACT_SOURCE.sha256}</code>. Compare with <code>X-Leandata-Contract-SHA256</code> when reporting contract drift.</p>
    <p>{contract.compatibility}<br/>旧 URL 和返回结构继续兼容；替代接口需要按各自参数调用，不会自动互相重定向。</p>
    <h3>Delivery / 交付</h3>
    <p>{contract.delivery.controls.direct} {contract.delivery.controls.no_direct}</p>
    <p>{contract.delivery.download_authentication}</p>
    <table className="tbl"><thead><tr><th>API method</th><th>Optional redirect</th><th>Signed download</th></tr></thead><tbody>{contract.delivery.redirects.map(row => <tr key={row.request_method}><td>{row.request_method}</td><td>{row.status}</td><td>{row.download_method}</td></tr>)}</tbody></table>
    <p>{contract.delivery.accounting}</p>
    <h3>Response metadata / 响应元数据</h3>
    <table className="tbl"><thead><tr><th>Header</th><th>Contract</th></tr></thead><tbody>{Object.entries(contract.response_headers).map(([name, text]) => <tr key={name}><td><code>{name}</code></td><td>{text}</td></tr>)}</tbody></table>
    <p>Logical tiers describe how bytes were served. Inspect source timestamps for freshness. Legacy tier values remain for compatibility; there is no scheduled removal. 逻辑数据层不代表实时性；旧字段继续兼容。</p>
    <h3>Errors / 错误处理</h3>
    <table className="tbl"><thead><tr><th>HTTP</th><th>Action</th></tr></thead><tbody>{contract.errors.map(row => <tr key={row.status}><td>{row.status}</td><td>{row.action}</td></tr>)}</tbody></table>
    <h3>Endpoint catalog / 接口目录</h3>
    {contract.operations.map(op => <section key={op.id} style={{ marginBottom: 24 }}>
      <h4><code>{op.path}</code></h4><p>{op.methods.join(" / ")} · {op.status} · {op.access}</p>
      <p>{op.summary} {contract.access_policies[op.access]}</p>
      {op.clocks && <p>{op.clocks}</p>}{op.notes && <p>{op.notes}</p>}
      {op.parameters.length > 0 && <table className="tbl"><thead><tr><th>Parameter</th><th>Required</th><th>Meaning</th></tr></thead><tbody>{op.parameters.map(p => <tr key={p.name}><td><code>{p.name}</code>{p.aliases && ` (aliases: ${p.aliases.join(", ")})`}</td><td>{p.required ? "yes" : "no"}</td><td>{p.description}</td></tr>)}</tbody></table>}
      {op.parameter_specification === "endpoint_article" && <p>Parameters and response fields: <a href={op.docs}>endpoint documentation</a>. 参数请查看接口文章。</p>}
      {op.error && <p>HTTP {op.error.status} · <code>{op.error.code}</code> · {op.error.message}</p>}
      {op.example && <><p>{op.example_note}</p><pre className="code">{`curl --get "https://api.leandata.uk${op.path}" \
  --header "Authorization: Bearer $LEANDATA_TOKEN"` + Object.entries(op.example.params).map(([k,v]) => ` \
  --data-urlencode "${k}=${v}"`).join("")}</pre></>}
    </section>)}
  </>;
}

const API_CATEGORIES = {
  market: { en: "Market data", zh: "行情数据" },
  financial: { en: "Financial data", zh: "财务数据" },
};

function ParamRow({ name, type, required, desc, zh }) {
  const lang = useCurrentLanguage();
  const isZh = lang === "zh";
  const descText = isZh ? (zh || desc) : desc;
  return (
    <tr>
      <td style={{ fontFamily: "var(--f-mono)", fontSize: 12, color: "var(--ink-strong)", whiteSpace: "nowrap" }}>{name}</td>
      <td style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>{type}</td>
      <td style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: required ? "var(--accent)" : "var(--ink-soft)" }}>
        {isZh ? (required ? "必填" : "可选") : (required ? "required" : "optional")}
      </td>
      <td style={{ fontSize: 12, color: "var(--ink-base)" }}>
        {descText}
      </td>
    </tr>
  );
}

function ParamTable({ rows }) {
  const lang = useCurrentLanguage();
  const isZh = lang === "zh";
  return (
    <table className="tbl" style={{ marginBottom: 20, width: "100%", fontSize: 13 }}>
      <thead>
        <tr>
          <th style={{ width: 180 }}>{isZh ? "参数名" : "Parameter"}</th>
          <th style={{ width: 90 }}>{isZh ? "类型" : "Type"}</th>
          <th style={{ width: 90 }}>{isZh ? "必填" : "Required"}</th>
          <th>{isZh ? "说明" : "Description"}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => <ParamRow key={i} {...r} />)}
      </tbody>
    </table>
  );
}

function EndpointBadge({ method, path }) {
  const colors = { POST: "var(--accent)", GET: "var(--ok)", WSS: "#8b5cf6" };
  return (
    <div className="card" style={{ padding: "10px 16px", marginBottom: 20, display: "flex", alignItems: "center", gap: 12 }}>
      <span className="method" style={{ background: colors[method] || "var(--accent)", color: "#fff", padding: "2px 8px", borderRadius: 4, fontFamily: "var(--f-mono)", fontSize: 11, fontWeight: 700 }}>{method}</span>
      <code style={{ fontFamily: "var(--f-mono)", fontSize: 13 }}>{path}</code>
    </div>
  );
}

const STOCK_COMMON = {
  symbols: { name: "symbols", type: "string", required: true, desc: "Comma-separated symbols, e.g. AAPL,MSFT", zh: "逗号分隔的标的代码列表，例如 AAPL,MSFT" },
  symbolPath: { name: "symbol", type: "path", required: true, desc: "Single ticker in the URL path, e.g. AAPL", zh: "URL 路径中的单个标的代码，例如 AAPL" },
  start: { name: "start", type: "string", required: true, desc: "Inclusive start time/date. ISO 8601 recommended.", zh: "起始时间/日期（包含），推荐 ISO 8601 格式" },
  end: { name: "end", type: "string", required: true, desc: "Exclusive end time/date. ISO 8601 recommended.", zh: "截止时间/日期（不含），推荐 ISO 8601 格式" },
  feed: { name: "feed", type: "string", required: false, desc: "iex is default; sip/delayed_sip/boats/overnight/otc depend on endpoint and entitlement.", zh: "数据源通道（默认 iex，可选 sip、delayed_sip、boats、overnight 等）" },
  limit: { name: "limit", type: "integer", required: false, desc: "Page size. Use next_page_token for pagination when returned.", zh: "单页最大条数，配合 next_page_token 翻页" },
  pageToken: { name: "page_token", type: "string", required: false, desc: "Pagination token from the previous response.", zh: "上一页返回的翻页游标 Token" },
  timeframe: { name: "timeframe", type: "string", required: true, desc: "1Min, 5Min, 15Min, 30Min, 1Hour, 1Day, etc.", zh: "K 线周期：1Min、5Min、15Min、30Min、1Hour、1Day 等" },
  sort: { name: "sort", type: "string", required: false, desc: "asc or desc for historical tick endpoints.", zh: "排序方式：asc（升序）或 desc（降序）" },
  tape: { name: "tape", type: "string", required: true, desc: "Tape A, B, or C. Example: tape=C for Nasdaq-listed symbols.", zh: "交易磁带：Tape A（纽交所）、B（美交所/ETF）或 C（纳斯达克）" },
};

const STOCK_ENDPOINT_GROUPS = [
  {
    title: "Multi-symbol market data",
    intro: "Batch endpoints for querying one or more stock symbols in one request.",
    endpoints: [
      {
        id: "stock-auctions",
        title: "Historical Auctions",
        route: "/v2/stocks/auctions",
        examplePath: "/v2/stocks/auctions?symbols=AAPL&start=2026-05-20&end=2026-05-21&limit=1&feed=sip",
        desc: "Auction prices for one or more stocks. Use this when you need official auction prints rather than continuous trade ticks.",
        zh: "查询一个或多个股票的历史集合竞价数据（Auction Prints）。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.start, STOCK_COMMON.end, { ...STOCK_COMMON.feed, desc: "Consolidated SIP feed for auction prints." }, STOCK_COMMON.limit, STOCK_COMMON.pageToken],
        keys: ["auctions", "next_page_token"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-bars",
        title: "Historical Bars",
        route: "/v2/stocks/bars",
        examplePath: "/v2/stocks/bars?symbols=AAPL&timeframe=1Day&start=2026-05-20&end=2026-05-21&limit=1&feed=sip",
        desc: "Historical OHLCV bars for multiple symbols.",
        zh: "多股票历史 OHLCV K 线（支持多周期与复权调整）。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.timeframe, STOCK_COMMON.start, STOCK_COMMON.end, STOCK_COMMON.feed, { name: "adjustment", type: "string", required: false, desc: "raw, split, dividend, or all." }, STOCK_COMMON.limit, STOCK_COMMON.pageToken],
        keys: ["bars", "next_page_token"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-latest-bars",
        title: "Latest Bars",
        route: "/v2/stocks/bars/latest",
        examplePath: "/v2/stocks/bars/latest?symbols=AAPL&feed=sip",
        desc: "Most recent minute bar for multiple symbols.",
        zh: "批量查询多股票最新分钟 K 线。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.feed],
        keys: ["bars"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-quotes",
        title: "Historical Quotes",
        route: "/v2/stocks/quotes",
        examplePath: "/v2/stocks/quotes?symbols=AAPL&start=2026-05-20T13:30:00Z&end=2026-05-20T14:00:00Z&limit=1&feed=sip",
        desc: "Historical bid/ask quote ticks for multiple symbols.",
        zh: "批量查询多股票历史逐笔报价（Quotes）。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.start, STOCK_COMMON.end, STOCK_COMMON.feed, STOCK_COMMON.limit, STOCK_COMMON.sort, STOCK_COMMON.pageToken],
        keys: ["quotes", "next_page_token"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-latest-quotes",
        title: "Latest Quotes",
        route: "/v2/stocks/quotes/latest",
        examplePath: "/v2/stocks/quotes/latest?symbols=AAPL&feed=sip",
        desc: "Latest quote for multiple symbols.",
        zh: "批量查询多股票最新实时报价（NBBO）。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.feed],
        keys: ["quotes"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-snapshots",
        title: "Snapshots",
        route: "/v2/stocks/snapshots",
        examplePath: "/v2/stocks/snapshots?symbols=AAPL&feed=sip",
        desc: "Composite latest state: latest trade, latest quote, minute bar, daily bar, and previous daily bar.",
        zh: "批量查询股票综合快照（最新成交、最新报价、分钟 K、日 K、前一日 K）。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.feed],
        keys: ["AAPL"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-trades",
        title: "Historical Trades",
        route: "/v2/stocks/trades",
        examplePath: "/v2/stocks/trades?symbols=AAPL&start=2026-05-20T13:30:00Z&end=2026-05-20T14:00:00Z&limit=1&feed=sip",
        desc: "Historical trade ticks for multiple symbols.",
        zh: "批量查询多股票历史逐笔成交（Trades）。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.start, STOCK_COMMON.end, STOCK_COMMON.feed, STOCK_COMMON.limit, STOCK_COMMON.sort, STOCK_COMMON.pageToken],
        keys: ["trades", "next_page_token"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-latest-trades",
        title: "Latest Trades",
        route: "/v2/stocks/trades/latest",
        examplePath: "/v2/stocks/trades/latest?symbols=AAPL&feed=sip",
        desc: "Latest trade for multiple symbols.",
        zh: "批量查询多股票最新成交记录。",
        params: [STOCK_COMMON.symbols, STOCK_COMMON.feed],
        keys: ["trades"],
        tested: "200 OK · Cacheable",
      },
    ],
  },
  {
    title: "Reference metadata",
    intro: "Lookup tables for translating stock market data condition and exchange codes.",
    endpoints: [
      {
        id: "stock-condition-codes",
        title: "Condition Codes",
        route: "/v2/stocks/meta/conditions/{ticktype}",
        examplePath: "/v2/stocks/meta/conditions/trade?tape=C",
        desc: "Maps condition code values to readable descriptions for trade or quote ticks.",
        zh: "查询成交与报价条件代码字典说明。",
        params: [{ name: "ticktype", type: "path", required: true, desc: "trade or quote." }, STOCK_COMMON.tape],
        keys: ["1", "4", "5", "6", "7", "8", "9", "@"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-exchange-codes",
        title: "Exchange Codes",
        route: "/v2/stocks/meta/exchanges",
        examplePath: "/v2/stocks/meta/exchanges",
        desc: "Maps exchange code values to readable venue names.",
        zh: "查询交易所代码与交易场所名称字典。",
        params: [],
        keys: ["A", "B", "C", "D", "E", "H", "I", "J"],
        tested: "200 OK · Cacheable",
      },
    ],
  },
  {
    title: "Single-symbol market data",
    intro: "Same data families as the batch endpoints, but scoped to one ticker in the URL path.",
    endpoints: [
      {
        id: "stock-single-bars",
        title: "Historical Bars, Single Symbol",
        route: "/v2/stocks/{symbol}/bars",
        examplePath: "/v2/stocks/AAPL/bars?timeframe=1Day&start=2026-05-20&end=2026-05-21&limit=1&feed=sip",
        desc: "Historical OHLCV bars for one stock.",
        zh: "单只股票历史 OHLCV K 线。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.timeframe, STOCK_COMMON.start, STOCK_COMMON.end, STOCK_COMMON.feed, STOCK_COMMON.limit, STOCK_COMMON.pageToken],
        keys: ["bars", "next_page_token", "symbol"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-single-latest-bar",
        title: "Latest Bar, Single Symbol",
        route: "/v2/stocks/{symbol}/bars/latest",
        examplePath: "/v2/stocks/AAPL/bars/latest?feed=sip",
        desc: "Latest minute bar for one stock.",
        zh: "单只股票最新分钟 K 线。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.feed],
        keys: ["bar", "symbol"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-single-quotes",
        title: "Historical Quotes, Single Symbol",
        route: "/v2/stocks/{symbol}/quotes",
        examplePath: "/v2/stocks/AAPL/quotes?start=2026-05-20T13:30:00Z&end=2026-05-20T14:00:00Z&limit=1&feed=sip",
        desc: "Historical quote ticks for one stock.",
        zh: "单只股票历史逐笔报价（Quotes）。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.start, STOCK_COMMON.end, STOCK_COMMON.feed, STOCK_COMMON.limit, STOCK_COMMON.sort, STOCK_COMMON.pageToken],
        keys: ["quotes", "next_page_token", "symbol"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-single-latest-quote",
        title: "Latest Quote, Single Symbol",
        route: "/v2/stocks/{symbol}/quotes/latest",
        examplePath: "/v2/stocks/AAPL/quotes/latest?feed=sip",
        desc: "Latest quote for one stock.",
        zh: "单只股票最新实时报价。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.feed],
        keys: ["quote", "symbol"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-single-snapshot",
        title: "Snapshot, Single Symbol",
        route: "/v2/stocks/{symbol}/snapshot",
        examplePath: "/v2/stocks/AAPL/snapshot?feed=sip",
        desc: "Composite latest state for one stock.",
        zh: "单只股票综合快照。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.feed],
        keys: ["dailyBar", "latestQuote", "latestTrade", "minuteBar", "prevDailyBar", "symbol"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-single-trades",
        title: "Historical Trades, Single Symbol",
        route: "/v2/stocks/{symbol}/trades",
        examplePath: "/v2/stocks/AAPL/trades?start=2026-05-20T13:30:00Z&end=2026-05-20T14:00:00Z&limit=1&feed=sip",
        desc: "Historical trade ticks for one stock.",
        zh: "单只股票历史逐笔成交（Trades）。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.start, STOCK_COMMON.end, STOCK_COMMON.feed, STOCK_COMMON.limit, STOCK_COMMON.sort, STOCK_COMMON.pageToken],
        keys: ["trades", "next_page_token", "symbol"],
        tested: "200 OK · Cacheable",
      },
      {
        id: "stock-single-latest-trade",
        title: "Latest Trade, Single Symbol",
        route: "/v2/stocks/{symbol}/trades/latest",
        examplePath: "/v2/stocks/AAPL/trades/latest?feed=sip",
        desc: "Latest trade for one stock.",
        zh: "单只股票最新成交记录。",
        params: [STOCK_COMMON.symbolPath, STOCK_COMMON.feed],
        keys: ["trade", "symbol"],
        tested: "200 OK · Cacheable",
      },
    ],
  },
];

function StockEndpointSection({ endpoint }) {
  const lang = useCurrentLanguage();
  const isZh = lang === "zh";
  return (
    <section style={{ marginBottom: 42 }}>
      <h2 id={endpoint.id} className="display-title" style={{ fontSize: 24, margin: "0 0 8px" }}>{endpoint.title}</h2>
      <p style={{ fontSize: 15, color: "var(--ink-base)", margin: "0 0 12px", lineHeight: 1.6 }}>
        {isZh ? (endpoint.zh || endpoint.desc) : endpoint.desc}
        {isZh && endpoint.desc && <><br/><span style={{ color: "var(--ink-soft)", fontSize: 12.5 }}>{endpoint.desc}</span></>}
        {!isZh && endpoint.zh && <><br/><span style={{ color: "var(--ink-soft)", fontSize: 12.5 }}>{endpoint.zh}</span></>}
      </p>
      <EndpointBadge method="GET" path={`${REST_BASE}${endpoint.route}`} />
      {endpoint.params.length > 0 ? <ParamTable rows={endpoint.params} /> : (
        <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 20px" }}>{isZh ? "无需必填查询参数。" : "No query parameters are required."}</p>
      )}
      <CopyCode className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}${endpoint.examplePath}"`}
      </CopyCode>
    </section>
  );
}

const BULK_SCHEMA_OPTIONS = [
  {
    id: "stock_minute",
    category: "Stocks",
    label: "Stock bars · 1 minute",
    detail: "SIP minute OHLCV · measured average ~49 MB per ticker for the reference archive",
  },
  {
    id: "stock_daily",
    category: "Stocks",
    label: "Stock bars · daily",
    detail: "SIP daily OHLCV · measured average ~0.4 MB per ticker",
  },
  {
    id: "options_eod_theta",
    category: "Options",
    label: "Option EOD · complete chain",
    detail: "Complete-chain options EOD · measured average ~360 MB per underlying",
  },
  {
    id: "options_eod_alpaca",
    category: "Options",
    label: "Option EOD · traded contracts",
    detail: "Traded-contract options EOD · measured average ~76 MB per underlying",
  },
  {
    id: "options_oi",
    category: "Options",
    label: "Option open interest",
    detail: "Historical contract-level OI · measured average ~167 MB per underlying",
  },
  {
    id: "options_contracts",
    category: "Options",
    label: "Option contracts",
    detail: "Contract reference rows · measured average ~27 MB per underlying",
  },
];

function formatBulkBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(2)} ${units[unit]}`;
}

function BulkOrderBody() {
  const [tickerText, setTickerText] = React.useState("AAPL, MSFT, NVDA");
  const [schemas, setSchemas] = React.useState(["options_eod_theta", "options_oi", "stock_minute"]);
  const [start, setStart] = React.useState("2021-01-01");
  const [end, setEnd] = React.useState("2026-07-22");
  const [estimate, setEstimate] = React.useState(null);
  const [username, setUsername] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [customRequest, setCustomRequest] = React.useState("");
  const [note, setNote] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [messageType, setMessageType] = React.useState("");

  const tickers = [...new Set(
    tickerText.split(/[\s,]+/).map(value => value.trim().toUpperCase()).filter(Boolean)
  )];

  const invalidateEstimate = () => {
    setEstimate(null);
    setMessage("");
    setMessageType("");
  };

  const toggleSchema = id => {
    setSchemas(current => current.includes(id)
      ? current.filter(value => value !== id)
      : [...current, id]);
    invalidateEstimate();
  };

  const requestEstimate = async () => {
    setLoading(true);
    setMessage("");
    setMessageType("");
    try {
      const response = await fetch("/api/bulk/estimate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tickers, schemas, start, end }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || "Estimate failed.");
      setEstimate(data);
    } catch (error) {
      setMessage(error.message);
      setMessageType("error");
    } finally {
      setLoading(false);
    }
  };

  const submitOrder = async () => {
    if (schemas.length === 0 && !customRequest.trim()) {
      setMessage("请选择至少一个数据集，或填写自定义 endpoint / 数据需求。");
      setMessageType("error");
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setMessage("请输入有效邮箱。");
      setMessageType("error");
      return;
    }
    setLoading(true);
    setMessage("");
    setMessageType("");
    try {
      const response = await fetch("/api/bulk/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tickers,
          schemas,
          start,
          end,
          username: username.trim(),
          phone: phone.trim(),
          email: email.trim(),
          custom_request: customRequest.trim(),
          note,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || "Order request failed.");
      setMessage(
        data.manual_quote_required
          ? `申请 ${data.order_id.slice(0, 8)} 已提交 · Kai 会根据联系方式与你确认并人工报价`
          : `订单 ${data.order_id.slice(0, 8)} 已提交 · 当前估价 ¥${data.estimated_price ?? "待确认"}`
      );
      setMessageType("success");
    } catch (error) {
      setMessage(error.message);
      setMessageType("error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ maxWidth: 1080, margin: "0 auto" }}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>One-off product · manual fulfillment</div>
      <h2 className="display-title" style={{ fontSize: 44, margin: "0 0 10px" }}>Bulk Download</h2>
      <p style={{ color: "var(--ink-muted)", maxWidth: 780, margin: "0 0 28px", lineHeight: 1.65 }}>
        Bulk Download 是一次性数据导出，不再作为 Basic REST 月度套餐销售。
        当前估价基于已测量的 2021-01-01 至 2026-07-22 完整归档窗口：
        前 50 GB 为 ¥50，之后每开始 1 GB 加 ¥1。最终价格按实际交付切片的未压缩字节计算。
      </p>

      <div className="bulk-layout" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.35fr) minmax(300px, .75fr)", gap: 20, alignItems: "start" }}>
        <div>
          <div className="card" style={{ padding: 22, marginBottom: 18 }}>
            <div className="eyebrow" style={{ marginBottom: 10 }}>1 · Tickers</div>
            <textarea
              className="input mono"
              value={tickerText}
              onChange={event => { setTickerText(event.target.value); invalidateEstimate(); }}
              rows={4}
              placeholder="AAPL, MSFT, NVDA"
              style={{ width: "100%", resize: "vertical", lineHeight: 1.6 }}
            />
            <div style={{ marginTop: 8, color: "var(--ink-soft)", fontSize: 12 }}>
              {tickers.length} unique ticker{tickers.length === 1 ? "" : "s"} · 最多 1,000 个
            </div>
          </div>

          <div className="card" style={{ padding: 22, marginBottom: 18 }}>
            <div className="eyebrow" style={{ marginBottom: 10 }}>2 · Requested range</div>
            <div className="bulk-date-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={{ color: "var(--ink-muted)", fontSize: 12 }}>Start
                <input className="input mono" type="date" value={start} onChange={event => { setStart(event.target.value); invalidateEstimate(); }} style={{ width: "100%", marginTop: 6 }} />
              </label>
              <label style={{ color: "var(--ink-muted)", fontSize: 12 }}>End
                <input className="input mono" type="date" value={end} onChange={event => { setEnd(event.target.value); invalidateEstimate(); }} style={{ width: "100%", marginTop: 6 }} />
              </label>
            </div>
            <div style={{ marginTop: 8, color: "var(--ink-soft)", fontSize: 12 }}>
              当前自动估价使用完整参考窗口；日期范围会保存在订单中，由交付时按实际切片结算。
            </div>
          </div>

          <div className="card" style={{ padding: 22 }}>
            <div className="eyebrow" style={{ marginBottom: 12 }}>3 · Measured datasets</div>
            <div className="bulk-dataset-grid" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
              {BULK_SCHEMA_OPTIONS.map(option => {
                const active = schemas.includes(option.id);
                return (
                  <button
                    type="button"
                    key={option.id}
                    onClick={() => toggleSchema(option.id)}
                    style={{
                      textAlign: "left",
                      padding: 14,
                      borderRadius: 8,
                      cursor: "pointer",
                      border: `1px solid ${active ? "var(--accent)" : "var(--rule)"}`,
                      background: active ? "var(--accent-soft)" : "var(--bg-paper)",
                      color: "var(--ink-base)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 5 }}>
                      <strong>{option.label}</strong>
                      <span className="mono" style={{ fontSize: 10, color: "var(--accent-ink)" }}>{active ? "SELECTED" : ""}</span>
                    </div>
                    <div className="mono" style={{ fontSize: 10, color: "var(--ink-soft)", marginBottom: 6 }}>{option.category} · {option.id}</div>
                    <div style={{ color: "var(--ink-muted)", fontSize: 12, lineHeight: 1.45 }}>{option.detail}</div>
                  </button>
                );
              })}
            </div>
            <div style={{ borderTop: "1px solid var(--rule)", marginTop: 18, paddingTop: 18 }}>
              <label style={{ color: "var(--ink-strong)", fontSize: 13, fontWeight: 600 }}>
                没找到需要的 endpoint / dataset？
              </label>
              <textarea
                className="input"
                value={customRequest}
                onChange={event => {
                  setCustomRequest(event.target.value);
                  setMessage("");
                  setMessageType("");
                }}
                maxLength={2000}
                rows={5}
                placeholder={"可直接描述需求，例如：\n需要 /v1/options/snapshot/gex 的历史每日快照，标的为 SPY、QQQ，日期 2024-01-01 至今，希望 CSV 交付。"}
                style={{ width: "100%", resize: "vertical", lineHeight: 1.55, marginTop: 8 }}
              />
              <div style={{ marginTop: 7, color: "var(--ink-soft)", fontSize: 12 }}>
                可以不选择上面的标准数据集。提交后会进入 admin，由 Kai 根据你留下的电话和邮箱人工联系报价。
              </div>
            </div>
          </div>
        </div>

        <div className="card bulk-estimate-panel" style={{ padding: 22, position: "sticky", top: 20 }}>
          <div className="eyebrow" style={{ marginBottom: 12 }}>Estimate & order</div>
          {estimate ? (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 16 }}>
                <div style={{ padding: 12, background: "var(--bg-canvas)", borderRadius: 7 }}>
                  <div className="eyebrow">Billable raw</div>
                  <div className="display-title" style={{ fontSize: 24 }}>{formatBulkBytes(estimate.estimated_raw_bytes)}</div>
                </div>
                <div style={{ padding: 12, background: "var(--bg-canvas)", borderRadius: 7 }}>
                  <div className="eyebrow">Expected transfer</div>
                  <div className="display-title" style={{ fontSize: 24 }}>{formatBulkBytes(estimate.estimated_transfer_bytes)}</div>
                </div>
              </div>
              <div style={{ borderTop: "1px solid var(--rule)", borderBottom: "1px solid var(--rule)", padding: "14px 0", marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                <span style={{ color: "var(--ink-muted)" }}>Reference-window estimate</span>
                <strong className="display-title" style={{ fontSize: 34 }}>¥{estimate.pricing?.estimated_price ?? "—"}</strong>
              </div>
            </>
          ) : (
            <p style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55, margin: "0 0 18px" }}>
              标准数据集可生成参考估价；自定义 endpoint 申请会直接进入人工报价队列。
              订单提交时服务器会重新计算标准数据集价格，不能使用浏览器篡改后的价格。
            </p>
          )}

          <button
            type="button"
            className="btn"
            onClick={requestEstimate}
            disabled={loading || tickers.length === 0 || schemas.length === 0}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {loading ? "Calculating…" : "Calculate size & price"}
          </button>

          <div style={{ marginTop: 18, paddingTop: 18, borderTop: "1px solid var(--rule)", display: "flex", flexDirection: "column", gap: 9 }}>
            <div style={{ color: "var(--ink-muted)", fontSize: 12, lineHeight: 1.5 }}>
              联系方式用于确认数据范围、交付格式和最终报价。
            </div>
            <input className="input" placeholder="Username · required" value={username} onChange={event => setUsername(event.target.value)} />
            <input className="input" placeholder="Phone · required" value={phone} onChange={event => setPhone(event.target.value)} />
            <input className="input" type="email" placeholder="Email · required" value={email} onChange={event => setEmail(event.target.value)} />
            <textarea className="input" rows={3} placeholder="Delivery format or additional notes · optional" value={note} onChange={event => setNote(event.target.value)} />
            <button
              type="button"
              className="btn primary"
              onClick={submitOrder}
              disabled={
                loading
                || !username.trim()
                || !phone.trim()
                || !email.trim()
                || (schemas.length === 0 && !customRequest.trim())
                || (schemas.length > 0 && tickers.length === 0)
              }
              style={{ width: "100%", justifyContent: "center" }}
            >
              Submit request →
            </button>
          </div>

          {message && (
            <div style={{
              marginTop: 12,
              padding: 10,
              borderRadius: 6,
              color: messageType === "success" ? "var(--ok)" : "var(--danger)",
              background: messageType === "success" ? "var(--ok-soft)" : "var(--danger-soft)",
              fontSize: 12,
            }}>{message}</div>
          )}
        </div>
      </div>
    </div>
  );
}

function FinancialSourceSelector({ active }) {
  const sources = [
    { id: "sec", title: "SEC fundamentals", zh: "SEC 财报（按申报日时点）", meta: "Filing-date PIT · Revenue · Income · Cash flow · Balance sheet", href: DOC_PATHS.financialSec },
    { id: "morningstar", title: "Morningstar", zh: "公司基本面历史（已停更）", meta: "Frozen at 2026-10-26 · history only", href: DOC_PATHS.financialMorningstar, logo: PROVIDER_LOGOS.morningstar, alt: "Morningstar logo" },
    { id: "eodhd", title: "Corporate events", zh: "财报、分红、拆股、并购与暂停交易事件", meta: "Earnings · Dividends · Splits · M&A · Halts", href: DOC_PATHS.financialEodhd },
    { id: "regular", title: "Regular / FMP", zh: "标准财务数据", meta: "50+ endpoints · statements · ratios · profiles", href: DOC_PATHS.financialRegular, logo: PROVIDER_LOGOS.fmp, alt: "FMP Data logo" },
  ];
  return (
    <section id="financial-source-selector" style={{ marginBottom: 26 }}>
      <div className="eyebrow" style={{ marginBottom: 9 }}>第一步 / Step 1</div>
      <h2 className="display-title" style={{ fontSize: 30, margin: "0 0 8px" }}>选择财务数据源 / Choose a financial data source</h2>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.6, margin: "0 0 14px" }}>
        按需要选择 SEC 财报、公司基本面、公司事件或标准财务接口，各类数据的可用日期请分别查看。
        <br/>Choose SEC fundamentals, company fundamentals, company events or standard financial endpoints. Check available dates separately for each source.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
        {sources.map((source) => {
          const selected = active === source.id;
          return (
            <a key={source.id} href={source.href} aria-current={selected ? "page" : undefined} className="provider-source-card" style={{ color: "var(--ink-strong)", textDecoration: "none" }}>
              {source.logo ? <img className="provider-source-logo" src={source.logo} alt={source.alt} loading="lazy" /> : <span className="provider-source-logo" aria-hidden="true" style={{ display: "grid", placeItems: "center", fontSize: 14, fontWeight: 700 }}>{source.id === "sec" ? "SEC" : "EVT"}</span>}
              <div>
                <strong style={{ display: "block", fontSize: 17, marginBottom: 3 }}>{source.title}{source.recommended ? <span style={{ display: "inline-block", fontSize: 11, fontWeight: 700, color: "var(--accent-ink)", background: "var(--accent-soft)", border: "1px solid var(--accent-rule)", borderRadius: 20, padding: "1px 9px", marginLeft: 8, verticalAlign: "middle" }}>推荐 RECOMMENDED</span> : null}</strong>
                <div style={{ fontSize: 13, color: "var(--ink-muted)", marginBottom: 5 }}>{source.zh}</div>
                <div style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>{source.meta}</div>
              </div>
              <span style={{ fontSize: 11, color: selected ? "var(--accent-ink)" : "var(--ink-soft)", whiteSpace: "nowrap" }}>{selected ? "SELECTED" : "OPEN →"}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}

function FmpDataOverview({ articleId } = {}) {
  const panel = {
    background: "var(--bg-paper)",
    border: "1px solid var(--rule)",
    borderRadius: 10,
    padding: "18px 20px",
  };
  return (
    <DocContent articleId={articleId} style={{ maxWidth: 860, margin: "0 auto" }}>
      <FinancialSourceSelector docAlwaysVisible active="" />
      <ProviderHero
        id="fmp-data-overview"
        provider="fmp"
        eyebrow="Regular financial provider · Premium"
        title="FMP financial data"
        zhTitle="FMP 标准财务数据"
        en="A fixed snapshot of US company statements, ratios, profiles and historical prices. These FMP data do not update automatically. Use your existing LeanData token."
        zh="提供美股财务三表、比率、公司资料和历史价格的固定快照。FMP 数据不自动更新，使用现有 LeanData Token 即可查询。"
        chips={["50+ endpoints", "statements", "ratios & growth", "company profiles", "Premium"]}
        alt="FMP Data provider logo"
      />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 22 }}>
        <div style={panel}>
          <div className="eyebrow" style={{ color: "var(--ink-soft)", marginBottom: 8 }}>访问权限 / Access</div>
          <div style={{ color: "var(--ink-strong)", fontWeight: 600, marginBottom: 6 }}>Premium 账户</div>
          <div style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}>使用您的 Leandata token 认证，无需额外的 API 密钥。<br/>Use <code>Authorization: Bearer YOUR_TOKEN</code> header.</div>
        </div>
        <div style={panel}>
          <div className="eyebrow" style={{ color: "var(--ink-soft)", marginBottom: 8 }}>数据类型 / Data Types</div>
          <div style={{ color: "var(--ink-strong)", fontWeight: 600, marginBottom: 6 }}>财报 + 指标 + 公司资料</div>
          <div style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}>包括损益表、资产负债表、现金流量表、财务比率、关键指标、公司简介等。<br/>Income statements, balance sheets, ratios, metrics, profiles, and more.</div>
        </div>
        <div style={panel}>
          <div className="eyebrow" style={{ color: "var(--ink-soft)", marginBottom: 8 }}>覆盖范围 / Coverage</div>
          <div style={{ color: "var(--ink-strong)", fontWeight: 600, marginBottom: 6 }}>美股主要公司</div>
          <div style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}>当前支持美股主要上市公司的历史财务数据。如有特定公司需求，请联系我们。<br/>Major US-listed companies. Contact us for specific coverage requests.</div>
        </div>
      </div>
      <div style={{ ...panel, borderColor: "var(--accent-rule)", background: "var(--accent-soft)", marginBottom: 22 }}>
        <strong style={{ color: "var(--accent-ink)" }}>查看完整接口文档</strong>
        <span style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.6 }}> 左侧 Financial data API 部分包含所有接口的详细参数、返回示例和使用说明。<br/>See the Financial data API section for complete documentation with parameters and examples.</span>
        <a href={DOC_PATHS.financialRegular} className="btn" style={{ marginLeft: 12, padding: "7px 11px", fontSize: 12 }}>打开文档 / Open Docs →</a>
      </div>
      <h3 id="fmp-snapshot-boundary" className="display-title" style={{ fontSize: 26, margin: "0 0 8px" }}>固定快照，不自动更新 / Fixed snapshot, no automatic updates</h3>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.7, margin: "0 0 22px" }}>
        FMP 接口读取已保存的固定快照，不会随新财报、公司更正或最新行情自动更新。接口中的报价、评级和分析师预测也属于快照，不代表当前值。
        <br/><br/>
        FMP endpoints read a fixed saved snapshot. New reports, restatements and market prices are not added automatically. Quotes, ratings and analyst estimates are snapshot values, not current values.
      </p>
      <p>需要持续更新的财报数据，请使用 <a href={DOC_PATHS.financialSec}>SEC 财报</a>（<a href={DOC_PATHS.financialMorningstar}>Morningstar</a> 日度数据已停更于 2026-10-26，仅供历史查询）；未来财报日期请使用 <a href={DOC_PATHS.financialEodhd}>公司事件</a>（/v1/events/corporate/calendar）。<br/>For updated financial statement data use SEC fundamentals (Morningstar daily data is frozen at 2026-10-26, history only); for upcoming earnings dates use <a href={DOC_PATHS.financialEodhd}>corporate events</a> (/v1/events/corporate/calendar).</p>
      <h3 id="fmp-future-data-families" className="display-title" style={{ fontSize: 26, margin: "0 0 8px" }}>选择其他数据源 / Other data sources</h3>
      <DocDesc zh="FMP 保留快照查询。持续更新的财报由 SEC 财报提供（Morningstar 已停更于 2026-10-26），事件数据由公司事件接口提供，请按所需数据选择接口。" en="FMP remains available for snapshot queries. SEC fundamentals provide continuously updated financial statement data (Morningstar is frozen at 2026-10-26), and the corporate events feed provides event data." />
    </DocContent>
  );
}

function FmpSnapshotNotice() {
  const isZh = useCurrentLanguage() === "zh";
  return <p data-fmp-snapshot-notice style={{ fontSize: 13, color: "var(--ink-muted)", marginBottom: 16 }}>
    <strong>{isZh ? "固定快照，不自动更新。" : "Fixed snapshot. No automatic updates."}</strong>{" "}
    {isZh ? "此 FMP 接口不会自动加入新财报、修订或最新行情。" : "This FMP endpoint does not automatically receive new reports, revisions or market prices."}
  </p>;
}

function FmpEndpointSection({ id, route, title, params, note }) {
  const fields = textOf(params);
  const query = new URLSearchParams();
  if (/\bsymbols\b/.test(fields)) query.set("symbols", "AAPL,MSFT");
  else if (/\bsymbol\b/.test(fields)) query.set("symbol", "AAPL");
  if (/\bfrom\b/.test(fields)) query.set("from", "2026-06-01");
  if (/\bto\b/.test(fields)) query.set("to", "2026-06-05");
  const example = `curl "${REST_BASE}${route}${query.size ? "?" + query.toString() : ""}" \\\n  -H "Authorization: Bearer <TOKEN>"`;
  return (
    <section style={{ padding: "20px 0", borderTop: "1px solid var(--rule)" }}>
      <h3 id={id} className="display-title" style={{ fontSize: 25, margin: "0 0 7px" }}>{title}</h3>
      <div style={{ fontFamily: "var(--f-mono)", fontSize: 13, color: "var(--accent-ink)", marginBottom: 8 }}>{route}</div>
      <FmpSnapshotNotice />
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65, margin: "0 0 10px" }}>
        <code>GET</code> or <code>POST</code> with <code>Authorization: Bearer TOKEN</code>. Parameters: {params}.
      </p>
      <p style={{ color: "var(--ink-soft)", fontSize: 13, lineHeight: 1.55, margin: 0 }}>{note}</p>
      {route.startsWith("/stable/") && <CopyCode className="code">{example}</CopyCode>}
    </section>
  );
}

const FMP_FOCUS_BOUNDARIES = [
  ["fmp-income-statement", "statements"],
  ["fmp-ratios", "ratios"],
  ["fmp-market-reference", "regular"],
];

function FmpFundamentalsBody({ focus, articleId }) {
  const isZh = useCurrentLanguage() === "zh";
  const panel = {
    background: "var(--bg-paper)",
    border: "1px solid var(--rule)",
    borderRadius: 10,
    padding: "18px 20px",
  };
  const mono = { fontFamily: "var(--f-mono)", fontSize: 12 };
  const rawSnapshotEndpoints = [
    ["/stable/quote", "股票报价 / Quote", "symbol; optional limit", "获取股票的最新报价数据（历史快照，非实时）。Get latest stock quote data (historical snapshot, not real-time)."],
    ["/stable/quote-short", "简版报价 / Quote short", "symbol; optional limit", "获取股票报价的精简版本，包含主要字段。Simplified quote with key fields only."],
    ["/stable/aftermarket-quote", "盘后报价 / Aftermarket quote", "symbol; optional limit", "获取盘后交易时段的报价数据。After-hours trading quote data."],
    ["/stable/aftermarket-trade", "盘后成交 / Aftermarket trade", "symbol; optional limit", "获取盘后交易时段的成交数据。After-hours trading data."],
    ["/stable/stock-price-change", "价格变化 / Price change", "symbol; optional limit", "获取股票价格变化数据（涨跌幅、涨跌额等）。Stock price change metrics (percent change, amount, etc.)."],
    ["/stable/market-capitalization", "市值 / Market cap", "symbol; optional limit", "获取公司当前市值。Current company market capitalization."],
    ["/stable/historical-market-capitalization", "历史市值 / Historical market cap", "symbol; optional from, to, limit", "获取公司历史市值数据，可按日期范围筛选。Historical market cap data with date range filtering."],
    ["/stable/batch-quote", "批量报价 / Batch quote", "optional symbols, limit", "一次查询多只股票的报价。可通过 symbols 参数指定股票列表。Query quotes for multiple stocks at once using symbols parameter."],
    ["/stable/batch-quote-short", "批量简版报价 / Batch quote short", "optional symbols, limit", "一次查询多只股票的精简报价。Simplified quotes for multiple stocks."],
    ["/stable/batch-aftermarket-quote", "批量盘后报价 / Batch aftermarket quote", "optional symbols, limit", "一次查询多只股票的盘后报价。After-hours quotes for multiple stocks."],
    ["/stable/batch-aftermarket-trade", "批量盘后成交 / Batch aftermarket trade", "optional symbols, limit", "一次查询多只股票的盘后成交。After-hours trades for multiple stocks."],
    ["/stable/market-capitalization-batch", "批量市值 / Batch market cap", "optional symbols, limit", "一次查询多家公司的市值。Market capitalization for multiple companies."],
    ["/stable/profile", "公司资料 / Company profile", "exactly one of symbol or cik; optional limit", "获取公司基本信息（名称、行业、地址、简介等）。可用股票代码或 CIK 查询。Company information including name, industry, address, description. Use stock symbol or CIK."],
    ["/stable/stock-peers", "同业公司 / Peer companies", "symbol; optional limit", "获取同行业的相似公司列表。List of peer companies in the same industry."],
    ["/stable/key-executives", "公司高管 / Key executives", "symbol; optional limit", "获取公司高管信息（姓名、职位、薪酬等）。Executive team information including names, titles, and compensation."],
    ["/stable/company-notes", "公司备注 / Company notes", "symbol; optional limit", "获取公司相关的备注信息。Company-related notes and commentary."],
    ["/stable/financial-reports-dates", "财报日期 / Report dates", "symbol; optional limit", "获取公司财报发布日期列表。Financial report filing dates."],
    ["/stable/employee-count", "员工数量 / Employee count", "symbol; optional limit", "获取公司当前员工数量。Current employee headcount."],
    ["/stable/historical-employee-count", "历史员工数 / Historical employees", "symbol; optional limit", "获取公司历史员工数量变化。Historical employee count over time."],
    ["/stable/shares-float", "流通股数 / Shares float", "symbol; optional limit", "获取流通股数量。Number of shares available for public trading."],
    ["/stable/shares-float-all", "流通股列表 / All shares float", "optional limit", "获取所有公司的流通股数据列表。Shares float data for all available companies."],
    ["/stable/dividends", "分红历史 / Dividend history", "symbol; optional from, to, limit", "获取公司分红历史记录（日期、金额等）。Historical dividend payments with dates and amounts."],
    ["/stable/splits", "拆股历史 / Stock split history", "symbol; optional from, to, limit", "获取股票拆分/合并历史记录。Historical stock splits and reverse splits."],
    ["/stable/analyst-estimates", "分析师预测 / Analyst estimates", "symbol; optional limit", "获取分析师对公司业绩的预测数据。Analyst earnings and revenue estimates."],
    ["/stable/price-target-summary", "目标价汇总 / Price target summary", "symbol; optional limit", "获取分析师目标价汇总（平均值、最高、最低）。Analyst price target summary (average, high, low)."],
    ["/stable/price-target-consensus", "目标价共识 / Price target consensus", "symbol; optional limit", "获取分析师目标价共识数据。Consensus analyst price targets."],
    ["/stable/discounted-cash-flow", "DCF 估值 / DCF valuation", "symbol; optional limit", "获取现金流折现估值结果。Discounted cash flow valuation."],
    ["/stable/custom-discounted-cash-flow", "自定义 DCF / Custom DCF", "symbol; optional limit", "获取自定义参数的 DCF 估值。Custom discounted cash flow with adjusted parameters."],
    ["/stable/levered-discounted-cash-flow", "杠杆 DCF / Levered DCF", "symbol; optional limit", "获取考虑财务杠杆的 DCF 估值。Levered discounted cash flow valuation."],
    ["/stable/custom-levered-discounted-cash-flow", "自定义杠杆 DCF / Custom levered DCF", "symbol; optional limit", "获取自定义参数的杠杆 DCF 估值。Custom levered DCF with adjusted parameters."],
    ["/stable/owner-earnings", "所有者收益 / Owner earnings", "symbol; optional limit", "获取所有者收益指标（巴菲特式估值指标）。Owner earnings metric (Buffett-style valuation)."],
    ["/stable/earnings", "业绩公告 / Earnings events", "symbol; optional from, to, limit", "获取公司业绩公告历史（实际业绩、预期、公告日期）。Historical earnings announcements with actual vs expected results."],
    ["/stable/grades", "评级记录 / Analyst grades", "symbol; optional limit", "获取分析师评级记录（买入、持有、卖出等）。Analyst rating history (buy, hold, sell)."],
    ["/stable/grades-consensus", "评级共识 / Rating consensus", "symbol; optional limit", "获取分析师评级的共识结果。Consensus analyst rating."],
    ["/stable/grades-historical", "历史评级 / Historical ratings", "symbol; optional limit", "获取分析师评级的历史变化。Historical analyst rating changes."],
    ["/stable/ratings-snapshot", "评分快照 / Rating scores", "symbol; optional limit", "获取公司各项评分（如 ESG 评分等）。Company rating scores (e.g., ESG scores)."],
    ["/stable/ratings-historical", "历史评分 / Historical scores", "symbol; optional limit", "获取公司评分的历史变化。Historical rating score changes."],
    ["/stable/revenue-geographic-segmentation", "地域收入 / Geographic revenue", "symbol; optional limit", "获取公司按地域划分的收入数据。Revenue breakdown by geographic region."],
    ["/stable/revenue-product-segmentation", "产品收入 / Product revenue", "symbol; optional limit", "获取公司按产品线划分的收入数据。Revenue breakdown by product segment."],
    ["/stable/available-countries", "可用国家 / Available countries", "optional limit", "获取数据覆盖的国家列表。List of countries covered in the dataset."],
    ["/stable/available-exchanges", "可用交易所 / Available exchanges", "optional limit", "获取数据覆盖的交易所列表。List of exchanges covered in the dataset."],
    ["/stable/available-industries", "可用行业 / Available industries", "optional limit", "获取数据覆盖的行业列表。List of industries covered in the dataset."],
    ["/stable/available-sectors", "可用板块 / Available sectors", "optional limit", "获取数据覆盖的板块列表。List of sectors covered in the dataset."],
    ["/stable/cik-list", "CIK 列表 / CIK list", "optional limit", "获取公司 CIK（中央索引码）列表。List of company CIK numbers (Central Index Key)."],
    ["/stable/delisted-companies", "退市公司 / Delisted companies", "optional limit", "获取已退市公司列表。List of delisted companies."],
    ["/stable/financial-statement-symbol-list", "财报 ticker 列表 / Financial statement symbol list", "optional limit", "获取有财报数据的股票列表。List of stocks with financial statement data."],
    ["/stable/stock-list", "股票目录 / Stock list", "optional limit", "获取数据覆盖的所有股票列表。List of all covered stocks."],
    ["/stable/symbol-change", "Ticker 变更 / Symbol change", "optional limit", "获取股票代码历史变更记录（如公司更名）。Historical ticker symbol changes (e.g., company renamings)."],
  ];

  return (
    <DocContent articleId={articleId} focus={focus} defaultSection="regular" boundaries={FMP_FOCUS_BOUNDARIES} style={{ maxWidth: 860, margin: "0 auto" }}>
      <FinancialSourceSelector docAlwaysVisible active="regular" />
      <ProviderHero
        id="fmp-fundamentals-overview"
        provider="fmp"
        eyebrow="Regular / FMP provider · Premium"
        title="Regular / FMP Financial API"
        zhTitle="Regular / FMP 财务数据 API"
        en="Query a fixed snapshot of company statements, ratios, profiles, analyst research and valuation data with your Premium token. FMP data do not update automatically."
        zh="Premium 账户可查询公司财报、比率、资料、分析师研究与估值数据的固定快照。FMP 数据不自动更新。"
        chips={["50+ endpoints", "GET + POST", "statements", "ratios & growth", "Premium"]}
        alt="FMP Data provider logo"
      />
      <FmpSnapshotNotice />

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginBottom: 28 }}>
        <div style={panel}>
          <div className="eyebrow" style={{ color: "var(--ink-soft)", marginBottom: 8 }}>身份认证 / Authentication</div>
          <div style={{ color: "var(--ink-strong)", fontWeight: 600, marginBottom: 6 }}>使用 Leandata Token</div>
          <div style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}>在请求头中添加 <code>Authorization: Bearer TOKEN</code>，无需额外的数据供应商密钥。<br/>Send the <code>Authorization: Bearer TOKEN</code> header; no additional data-vendor key is required.</div>
        </div>
        <div style={panel}>
          <div className="eyebrow" style={{ color: "var(--ink-soft)", marginBottom: 8 }}>数据覆盖 / Coverage</div>
          <div style={{ color: "var(--ink-strong)", fontWeight: 600, marginBottom: 6 }}>样本股票池</div>
          <div style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}>Beta 版本覆盖主要美股的财务数据。如需特定股票，请联系我们。<br/>Beta covers major US stocks. Contact us for specific stock requests.</div>
        </div>
        <div style={panel}>
          <div className="eyebrow" style={{ color: "var(--ink-soft)", marginBottom: 8 }}>数据类型 / Data Types</div>
          <div style={{ color: "var(--ink-strong)", fontWeight: 600, marginBottom: 6 }}>财报 + 行情 + 公司资料</div>
          <div style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}>包括财务报表、财务指标、股票报价、公司信息、分析师预测等。<br/>Includes statements, metrics, quotes, profiles, analyst estimates.</div>
        </div>
      </div>

      <div style={{ ...panel, borderColor: "var(--accent-rule)", background: "var(--accent-soft)", marginBottom: 28 }}>
        <strong style={{ color: "var(--accent-ink)" }}>Beta 已开放 / Beta Available</strong>
        <span style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.6 }}> Premium 用户可以查询样本股票的财报、财务指标和公司资料。欢迎反馈缺失的股票或数据。<br/>Premium users can query statements, metrics, and profiles for sample stocks. Feedback welcome for missing data.</span>
      </div>

      <div style={{ ...panel, marginBottom: 28 }}>
        <h3 className="display-title" style={{ fontSize: 24, margin: "0 0 8px" }}>关于数据更新 / About Data Updates</h3>
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.7, margin: 0 }}>
          当前数据来自定期采购的批量数据。公司可能修订历史财务数据（如重述、更正等）。后续将提供版本化的历史数据查询，记录每次更新的时间。
          <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Current data is from bulk snapshots. Companies may revise historical financials (restatements, corrections). Future updates will provide versioned historical queries with capture timestamps.</span>
        </p>
      </div>

      <h3 id="fmp-request-examples" className="display-title" style={{ fontSize: 28, margin: "0 0 10px" }}>请求示例 / Request Examples</h3>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.6, margin: "0 0 14px", maxWidth: 830 }}>
        发送 HTTPS <code>GET</code> 请求到 <code>https://api.leandata.uk</code>，请求头中携带您的 Leandata token。
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Send HTTPS <code>GET</code> requests to <code>https://api.leandata.uk</code> with your Leandata token in the Authorization header.</span>
      </p>

      <h3 className="display-title" style={{ fontSize: 28, margin: "28px 0 10px" }}>可用接口 / Available Endpoints</h3>
      <div style={{ overflowX: "auto", marginBottom: 16 }}>
        <table className="tbl card" style={{ width: "100%", minWidth: 700, overflow: "hidden" }}>
          <thead><tr><th>接口路径 / Route</th><th>数据类型 / Data Type</th><th>参数 / Parameters</th></tr></thead>
          <tbody>
            <tr><td style={mono}>/stable/income-statement</td><td>利润表 / Income statement</td><td><code>symbol</code>, 可选 <code>period</code>, <code>limit</code></td></tr>
            <tr><td style={mono}>/stable/balance-sheet-statement</td><td>资产负债表 / Balance sheet</td><td><code>symbol</code>, 可选 <code>period</code>, <code>limit</code></td></tr>
            <tr><td style={mono}>/stable/cash-flow-statement</td><td>现金流量表 / Cash flow</td><td><code>symbol</code>, 可选 <code>period</code>, <code>limit</code></td></tr>
            <tr><td style={mono}>/stable/ratios</td><td>财务比率 / Financial ratios</td><td><code>symbol</code>, <code>period=annual|quarter</code>, <code>limit</code></td></tr>
            <tr><td style={mono}>/stable/ratios-ttm</td><td>财务比率（TTM）/ Ratios TTM</td><td><code>symbol</code></td></tr>
            <tr><td style={mono}>/stable/key-metrics</td><td>关键指标 / Key metrics</td><td><code>symbol</code>, <code>period=annual|quarter</code>, <code>limit</code></td></tr>
            <tr><td style={mono}>/stable/key-metrics-ttm</td><td>关键指标（TTM）/ Metrics TTM</td><td><code>symbol</code></td></tr>
            <tr><td style={mono}>/stable/*-statement-growth</td><td>财报增长率 / Statement growth</td><td><code>symbol</code>, <code>period=annual</code></td></tr>
            <tr><td style={mono}>/stable/financial-growth</td><td>财务增长汇总 / Financial growth</td><td><code>symbol</code>, <code>period=annual</code></td></tr>
            <tr><td style={mono}>/stable/enterprise-values</td><td>企业价值 / Enterprise value</td><td><code>symbol</code>, <code>period=annual|quarter</code>, <code>limit</code></td></tr>
            <tr><td style={mono}>/stable/financial-scores</td><td>财务评分 / Financial scores</td><td><code>symbol</code></td></tr>
            <tr><td style={mono}>/v1/pit/fmp/*</td><td>历史版本查询 / Versioned query</td><td><code>symbol</code>, <code>as_of</code>, <code>package_sha256</code></td></tr>
          </tbody>
        </table>
      </div>

      <h3 id="fmp-endpoint-subsections" className="display-title" style={{ fontSize: 28, margin: "32px 0 4px" }}>接口详细说明 / Endpoint Details</h3>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.6, margin: "0 0 4px" }}>
        每个端点均定义自己的字段、时间周期、限制与可用范围。
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Each endpoint defines its own fields, timeframes, limits, and availability.</span>
      </p>
      <FmpEndpointSection id="fmp-historical-price-eod" route="/stable/historical-price-eod/full" title="历史收盘价 / Historical EOD Price" params={<><code>symbol</code>, <code>from</code>, <code>to</code></>} note="获取股票的历史每日收盘价数据。Get historical end-of-day price data." />
      <FmpEndpointSection id="fmp-income-statement" route="/stable/income-statement" title="利润表 / Income Statement" params={<><code>symbol</code>, 可选 <code>period=annual|quarter</code>, <code>limit</code></>} note="获取公司利润表数据。可查询年报或季报。Get company income statement data. Query annual or quarterly reports." />
      <FmpEndpointSection id="fmp-balance-sheet-statement" route="/stable/balance-sheet-statement" title="资产负债表 / Balance Sheet" params={<><code>symbol</code>, 可选 <code>period=annual|quarter</code>, <code>limit</code></>} note="获取公司资产负债表数据。Get company balance sheet data." />
      <FmpEndpointSection id="fmp-cash-flow-statement" route="/stable/cash-flow-statement" title="现金流量表 / Cash Flow Statement" params={<><code>symbol</code>, 可选 <code>period=annual|quarter</code>, <code>limit</code></>} note="获取公司现金流量表数据。Get company cash flow statement data." />
      <FmpEndpointSection id="fmp-pit-statements" route="/v1/pit/fmp/{income-statement|balance-sheet-statement|cash-flow-statement}" title="历史版本财报查询 / Versioned Statements" params={<><code>symbol</code>, <code>period</code>, <code>as_of</code>, <code>package_sha256</code></>} note="查询特定时间点的财报数据版本。需指定版本标识符。Query financial statements as of a specific date. Requires version identifier." />
      <FmpEndpointSection id="fmp-ratios" route="/stable/ratios" title="财务比率 / Financial Ratios" params={<><code>symbol</code>, <code>period=annual|quarter</code>, <code>limit</code></>} note="获取财务比率（如流动比率、负债率等）。Get financial ratios like current ratio, debt ratio, etc." />
      <FmpEndpointSection id="fmp-ratios-ttm" route="/stable/ratios-ttm" title="财务比率（TTM）/ Ratios TTM" params={<><code>symbol</code>, 可选 <code>limit</code></>} note="获取过去12个月的财务比率。Get trailing-twelve-month financial ratios." />
      <FmpEndpointSection id="fmp-key-metrics" route="/stable/key-metrics" title="关键指标 / Key Metrics" params={<><code>symbol</code>, <code>period=annual|quarter</code>, <code>limit</code></>} note="获取关键财务指标（如市盈率、ROE等）。Get key financial metrics like P/E ratio, ROE, etc." />
      <FmpEndpointSection id="fmp-key-metrics-ttm" route="/stable/key-metrics-ttm" title="关键指标（TTM）/ Metrics TTM" params={<><code>symbol</code>, 可选 <code>limit</code></>} note="获取过去12个月的关键财务指标。Get trailing-twelve-month key metrics." />
      <FmpEndpointSection id="fmp-income-statement-growth" route="/stable/income-statement-growth" title="利润表增长率 / Income Growth" params={<><code>symbol</code>, <code>period=annual</code>, <code>limit</code></>} note="获取利润表各项的同比增长率。Get year-over-year growth rates for income statement items." />
      <FmpEndpointSection id="fmp-balance-sheet-statement-growth" route="/stable/balance-sheet-statement-growth" title="资产负债表增长率 / Balance Sheet Growth" params={<><code>symbol</code>, <code>period=annual</code>, <code>limit</code></>} note="获取资产负债表各项的同比增长率。Get year-over-year growth rates for balance sheet items." />
      <FmpEndpointSection id="fmp-cash-flow-statement-growth" route="/stable/cash-flow-statement-growth" title="现金流量表增长率 / Cash Flow Growth" params={<><code>symbol</code>, <code>period=annual</code>, <code>limit</code></>} note="获取现金流量表各项的同比增长率。Get year-over-year growth rates for cash flow items." />
      <FmpEndpointSection id="fmp-financial-growth" route="/stable/financial-growth" title="财务增长汇总 / Financial Growth Summary" params={<><code>symbol</code>, <code>period=annual</code>, <code>limit</code></>} note="获取财务数据整体增长情况汇总。Get overall financial growth summary." />
      <FmpEndpointSection id="fmp-enterprise-values" route="/stable/enterprise-values" title="企业价值 / Enterprise Value" params={<><code>symbol</code>, <code>period=annual|quarter</code>, <code>limit</code></>} note="获取企业价值历史数据。Get historical enterprise value data." />
      <FmpEndpointSection id="fmp-financial-scores" route="/stable/financial-scores" title="财务评分 / Financial Scores" params={<><code>symbol</code>, 可选 <code>limit</code></>} note="获取 Altman Z-Score、Piotroski F-Score 等财务健康评分。Get Altman Z-Score, Piotroski F-Score, and other financial health scores." />
      <h3 id="fmp-market-reference" className="display-title" style={{ fontSize: 28, margin: "32px 0 4px" }}>行情与公司资料接口 / Market Data & Company Info</h3>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65, margin: "0 0 4px" }}>
        以下接口提供股票报价、公司资料、分析师评级等数据。
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>The following endpoints provide stock quotes, company profiles, analyst ratings, and more.</span>
      </p>
      {rawSnapshotEndpoints.map(([route, title, params, note]) => (
        <FmpEndpointSection key={route} id={`fmp-${route.slice("/stable/".length)}`} route={route} title={title} params={params} note={note} />
      ))}

      <pre className="code" style={{ marginBottom: 22 }}>
{`# 获取股票报价（示例使用 AAPL，返回历史数据非实时）
# Get stock quote (example uses AAPL, returns historical data not real-time)
curl "https://api.leandata.uk/stable/quote?symbol=AAPL" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 响应示例 / Response example
[
  {
    "symbol": "AAPL",
    "name": "Apple Inc.",
    "price": 178.45,
    "change": 2.15,
    "changesPercentage": 1.22,
    "dayLow": 176.30,
    "dayHigh": 179.20,
    "yearHigh": 199.62,
    "yearLow": 164.08,
    "marketCap": 2750000000000,
    "volume": 45678900,
    "avgVolume": 52000000,
    "timestamp": 1722729600
  }
]

# 获取年度利润表（最近5年）
# Get annual income statement (latest 5 years)
curl "https://api.leandata.uk/stable/income-statement?symbol=AAPL&period=annual&limit=5" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取季度资产负债表（最近4个季度）
# Get quarterly balance sheet (latest 4 quarters)
curl "https://api.leandata.uk/stable/balance-sheet-statement?symbol=AAPL&period=quarter&limit=4" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取年度现金流量表
# Get annual cash flow statement
curl "https://api.leandata.uk/stable/cash-flow-statement?symbol=AAPL&period=annual&limit=5" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 查询历史版本财报（需指定时间点和版本标识）
# Query versioned statement (requires timestamp and version identifier)
curl "https://api.leandata.uk/v1/pit/fmp/income-statement?symbol=AAPL&as_of=2026-08-01T00:00:00Z&package_sha256=PACKAGE_SHA256" \\
  -H "Authorization: Bearer YOUR_TOKEN"`}
      </pre>

      <pre className="code" style={{ marginBottom: 22 }}>
{`# 获取季度财务比率
# Get quarterly financial ratios
curl "https://api.leandata.uk/stable/ratios?symbol=TSLA&period=quarter&limit=4" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取 TTM 财务比率（不需要 period 参数）
# Get TTM ratios (no period parameter needed)
curl "https://api.leandata.uk/stable/ratios-ttm?symbol=MSFT" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取关键财务指标
# Get key financial metrics
curl "https://api.leandata.uk/stable/key-metrics?symbol=GOOGL&period=annual&limit=5" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取年度财务增长率
# Get annual financial growth
curl "https://api.leandata.uk/stable/financial-growth?symbol=NVDA&period=annual&limit=5" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# 获取企业价值和财务评分
# Get enterprise value and financial scores
curl "https://api.leandata.uk/stable/enterprise-values?symbol=META&period=quarter&limit=4" \\
  -H "Authorization: Bearer YOUR_TOKEN"
curl "https://api.leandata.uk/stable/financial-scores?symbol=AMZN" \\
  -H "Authorization: Bearer YOUR_TOKEN"`}
      </pre>

      <h3 className="display-title" style={{ fontSize: 28, margin: "0 0 10px" }}>响应示例 / Response Example</h3>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.6, margin: "0 0 14px", maxWidth: 830 }}>
        接口返回 JSON 数组格式。以下是利润表数据的响应示例（字段值仅作示意）：
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Endpoints return JSON arrays. Below is an income statement response example (values are illustrative):</span>
      </p>
      <pre className="code" style={{ marginBottom: 22 }}>
{`HTTP/1.1 200 OK
Content-Type: application/json

[
  {
    "date": "2025-12-31",
    "symbol": "AAPL",
    "reportedCurrency": "USD",
    "cik": "0000320193",
    "fillingDate": "2026-02-01",
    "acceptedDate": "2026-02-01T16:30:00.000Z",
    "calendarYear": "2025",
    "period": "FY",
    "revenue": 394328000000,
    "costOfRevenue": 214137000000,
    "grossProfit": 180191000000,
    "operatingIncome": 114301000000,
    "netIncome": 96995000000,
    "eps": 6.13,
    "epsdiluted": 6.11
  }
]`}
      </pre>

      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.6, margin: "0 0 14px", maxWidth: 830 }}>
        财务比率接口返回的字段包括 <code>currentRatio</code>（流动比率）、<code>quickRatio</code>（速动比率）、<code>debtToEquityRatio</code>（负债权益比）、<code>priceToEarningsRatio</code>（市盈率）、<code>returnOnEquity</code>（ROE）等。TTM 字段通常以 <code>TTM</code> 结尾。字段缺失或为 null 时表示数据源没有提供该字段，请勿当作零处理。
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Ratios endpoints return fields like <code>currentRatio</code>, <code>quickRatio</code>, <code>debtToEquityRatio</code>, <code>priceToEarningsRatio</code>, <code>returnOnEquity</code>, etc. TTM fields typically end with <code>TTM</code>. Missing or null fields indicate unavailable data—do not treat as zero.</span>
      </p>

      <h2 id="fmp-calendar-support" className="display-title" style={{ fontSize: 28 }}>财报日历与财报数据 / Earnings calendar & financials</h2>
      <DocDesc zh="未来的财报发布日期使用公司事件接口；营收、净利润、现金流等财报数据使用 SEC 财报（Morningstar 已停更于 2026-10-26）。" en="Use the corporate events feed for upcoming earnings dates and SEC fundamentals for revenue, net income, cash flow and other financial statement data (Morningstar is frozen at 2026-10-26)." />
      <DailyFinancialRefresh />
      <BilingualDataTable columns={[["Need", "需求"], ["Endpoint", "使用接口"]]} rows={[
        [["Upcoming earnings dates", "未来财报日期"], <a href={DOC_PATHS.financialEodhd}>/v1/events/corporate/calendar?types=earnings_scheduled</a>],
        [["Dividends and ex-dividend dates", "分红与除息日"], <a href={DOC_PATHS.financialEodhd}>/v1/events/corporate/calendar?types=dividend</a>],
        [["Financial statement data", "财报基本面数据"], <a href={DOC_PATHS.financialSec}>SEC · /v1/fundamentals/sec/history</a>],
        [["Fundamentals history to 2026-10-26", "2026-10-26 之前的基本面历史"], <a href={DOC_PATHS.financialMorningstar}>Morningstar · /v1/fundamentals/morningstar/v3/history</a>],
      ]} />
      <p>{isZh ? "旧的 /stable/earnings-calendar 和 /stable/dividends-calendar 接口仍返回 501，请使用上述公司事件接口。" : "The older /stable/earnings-calendar and /stable/dividends-calendar routes still return 501. Use the corporate events endpoints above."}</p>

      <h3 id="fmp-request-contract" className="display-title" style={{ fontSize: 28, margin: "0 0 10px" }}>参数说明 / Parameters</h3>
      <div style={{ overflowX: "auto", marginBottom: 22 }}>
        <table className="tbl card" style={{ width: "100%", minWidth: 700, overflow: "hidden" }}>
          <thead><tr><th>参数 / Parameter</th><th>用途 / Usage</th><th>说明 / Notes</th></tr></thead>
          <tbody>
            <tr><td style={mono}>symbol</td><td>股票代码（必需）/ Required ticker</td><td>使用上市公司代码，例如 <code>AAPL</code>、<code>TSLA</code>。Use listed ticker symbol like <code>AAPL</code>, <code>TSLA</code>.</td></tr>
            <tr><td style={mono}>period</td><td>时间周期（可选）/ Optional period</td><td><code>annual</code>（年报）或 <code>quarter</code>（季报）。TTM 和评分接口不需要此参数。<br/><code>annual</code> or <code>quarter</code>. Not needed for TTM and scores endpoints.</td></tr>
            <tr><td style={mono}>limit</td><td>返回条数（可选）/ Optional row limit</td><td>限制返回的记录数量，例如 <code>limit=5</code> 返回最近5条。<br/>Limit number of records returned, e.g., <code>limit=5</code> for latest 5 records.</td></tr>
            <tr><td style={mono}>as_of</td><td>查询时间点（版本查询必需）/ Required for versioned queries</td><td>ISO-8601 时间戳格式。仅历史版本查询接口需要。<br/>ISO-8601 timestamp. Only required for versioned query endpoints.</td></tr>
            <tr><td style={mono}>package_sha256</td><td>版本标识符（版本查询必需）/ Version identifier</td><td>数据版本的唯一标识。用于可重复查询。<br/>Unique version identifier for reproducible queries.</td></tr>
          </tbody>
        </table>
      </div>

      <h3 id="fmp-response-metadata" className="display-title" style={{ fontSize: 28, margin: "0 0 10px" }}>数据覆盖说明 / Coverage Notes</h3>
      <ul style={{ margin: "0 0 24px", paddingLeft: 20, color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.8 }}>
        <li><strong>更新方式 / Updates:</strong> 固定快照，不自动更新。<br/>Fixed snapshot; no automatic updates.</li>
        <li><strong style={{ color: "var(--ink-strong)" }}>当前覆盖范围 / Current coverage:</strong> Beta 版本覆盖主要美股的财报、财务指标、股票报价、公司资料、分析师预测、评级、DCF 估值、收入分部等数据。<br/>Beta version covers major US stocks with statements, metrics, quotes, profiles, analyst estimates, ratings, DCF valuations, revenue segments.</li>
        <li><strong style={{ color: "var(--ink-strong)" }}>空结果处理 / Empty results:</strong> 如果返回空数组 <code>[]</code>，表示该股票暂无此类数据，非接口错误。<br/>Empty array <code>[]</code> means no data available for the stock, not an error.</li>
        <li><strong style={{ color: "var(--ink-strong)" }}>暂未提供 / Not yet available:</strong> 机构持仓（institutional holdings）、ETF 持仓数据暂未提供。<br/>Institutional holdings and ETF holdings are not yet available.</li>
        <li><strong style={{ color: "var(--ink-strong)" }}>样本股票池 / Sample universe:</strong> 这是 Beta 测试版本，并非所有股票都有完整数据覆盖。如遇空数组，说明该股票暂未包含在数据集中。<br/>This is Beta—not all tickers have full coverage. Empty arrays indicate the stock is not yet included.</li>
      </ul>

      <h3 className="display-title" style={{ fontSize: 28, margin: "0 0 10px" }}>注意事项 / Important Notes</h3>
      <ul style={{ margin: "0 0 24px", paddingLeft: 20, color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.8 }}>
        <li><strong style={{ color: "var(--ink-strong)" }}>公司修订 / Company revisions:</strong> 公司后续发布的新财报或修订不会自动加入 FMP 快照。<br/>New reports and later company revisions are not automatically added to the FMP snapshot.</li>
        <li><strong style={{ color: "var(--ink-strong)" }}>不同数据类型独立 / Data types are independent:</strong> 股价数据、财报数据、财务比率、预测数据等来自不同数据集。某股票有股价数据不代表一定有财报数据。<br/>Price data, statements, ratios, and estimates are separate datasets. Having price data doesn't guarantee statement data.</li>
        <li><strong style={{ color: "var(--ink-strong)" }}>字段可能缺失 / Fields may be missing:</strong> 不同公司、不同时期的财报字段可能不同。代码应容忍字段缺失或为 null，不要将其当作 0 处理。<br/>Company, period, and filing availability vary. Code should handle missing or null fields, not infer zero.</li>
      </ul>

      <h3 className="display-title" style={{ fontSize: 28, margin: "0 0 10px" }}>需要更新的数据 / Updated data</h3>
      <p>财报基本面数据使用 <a href={DOC_PATHS.financialMorningstar}>Morningstar</a>，未来财报节点使用 <a href={DOC_PATHS.financialEodhd}>公司事件</a>。Morningstar 与公司事件的每日更新安排不适用于 FMP 快照。<br/>Use Morningstar for updated financial statement data and corporate events for upcoming earnings dates. Their daily refresh schedules do not apply to FMP snapshots.</p>

      <div style={{ ...panel, borderColor: "var(--accent-rule)", background: "var(--accent-soft)", marginBottom: 8 }}>
        <strong style={{ color: "var(--accent-ink)" }}>使用提示 / Usage Tip</strong>
        <span style={{ color: "var(--ink-muted)", fontSize: 13, lineHeight: 1.55 }}> 只需使用您的 Leandata token，无需额外的数据供应商密钥。如需查询特定历史版本，保存对应的 <code>as_of</code> 时间和 <code>package_sha256</code> 标识符。<br/>Use your Leandata token only; no additional data-vendor key is required. To reproduce a specific version, save its <code>as_of</code> timestamp and <code>package_sha256</code> identifier.</span>
      </div>
    </DocContent>
  );
}


function DailyFinancialRefresh() {
  const isZh = useCurrentLanguage() === "zh";
  return <p data-financial-refresh-schedule style={{ fontSize: 13, color: "var(--ink-muted)", marginBottom: 20 }}>
    <strong>{isZh ? "更新频率：" : "Updates: "}</strong>
    {isZh ? "SEC 财报每天纽约 05:00 起更新，公司事件 06:45 / 18:15 装载；最新数据日期以 coverage 为准。" : "SEC fundamentals update daily from 05:00 New York time; corporate events load at 06:45 and 18:15. Check coverage for the latest data date."}
  </p>;
}

function EodhdEventsBody({ articleId } = {}) {
  const isZh = useCurrentLanguage() === "zh";
  const heading = (en, zh) => isZh ? zh : en;
  return <DocContent articleId={articleId} style={{ maxWidth: 860 }}>
    <h2 id="eodhd-overview" className="display-title">{heading("Earnings & company events", "财报与公司事件")}</h2>
    <DocDesc zh="查询已收录的美股近期财报、分红和拆股事件。需要 Premium；这套 Upcoming 数据不是所有已公告远期事件的完整日历。" en="Query captured near-term US earnings, dividend and split events. Requires Premium. This Upcoming feed is not a complete calendar of every announced future event." />
    <DailyFinancialRefresh />
    <BilingualDataTable columns={[["Dataset", "数据集"], ["Content", "内容"]]} rows={[
      ["earnings", ["Upcoming earnings dates and EPS estimates (default)", "未来财报日期及每股收益预期（默认）"]],
      ["dividends", ["Dividend amounts, ex-dividend dates and payment dates", "分红金额、除息日及支付日"]],
      ["splits", ["Stock split dates and ratios, when available", "已收录的拆股日期及比例"]],
    ]} />
    <p>{isZh ? "要查询营收、净利润、现金流等财报数据，请使用 " : "For revenue, net income, cash flow and other financial statement data, use "}<a href={DOC_PATHS.financialMorningstar}>{isZh ? "Morningstar 基本面接口" : "Morningstar fundamentals"}</a>{isZh ? "，同样预计每天美西早上 06:00 起更新。" : ", also expected to refresh daily from 06:00 Pacific time."}</p>
    <h3>{heading("Get started", "开始使用")}</h3>
    <ol>
      <li>{isZh ? "查询覆盖范围，找到最近一次更新的日期。" : "Check coverage to find the latest available data date."}</li>
      <li>{isZh ? "用这个日期查询事件日历，再按返回的财报日期选择未来事件。" : "Request the event calendar for that data date, then select upcoming report dates from the results."}</li>
    </ol>
    <p><a href={docArticlePath("financial-eodhd", "eodhd-history")}>{heading("Query event calendar →", "查询事件日历 →")}</a> · <a href={docArticlePath("financial-eodhd", "eodhd-coverage")}>{heading("Check data coverage →", "查询覆盖范围 →")}</a></p>

    <p>{isZh ? "来源说明：财报与股息 Upcoming 数据面向未来约 7 天的事件，我们只提供实际收录的股票与记录。PG、MSFT 等股票在某天返回空，不证明它们没有已公告股息，也不能用另一只股票有记录来证明这两只的覆盖。" : "Source scope: the earnings and dividend Upcoming feeds focus on events roughly seven days ahead. We serve captured symbols and records only. An empty day for PG, MSFT or another stock does not prove no announced dividend; records for another stock do not establish coverage for it."}</p>
    <p><a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://www.quantconnect.com/docs/v2/writing-algorithms/datasets/eod-historical-data/upcoming-earnings" target="_blank" rel="noopener noreferrer">Upcoming earnings source</a>{" · "}<a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://www.quantconnect.com/docs/v2/writing-algorithms/datasets/eod-historical-data/upcoming-dividends" target="_blank" rel="noopener noreferrer">Upcoming dividends source</a></p>

    <h2 id="eodhd-fields" className="display-title">{heading("Response fields", "返回字段")}</h2>
    <DocDesc zh="事件信息在每条记录的 payload 中。财报日期可能调整，设置提醒时请使用最近一次更新的数据。" en="Event details are in each record's payload. Earnings dates can change; use the latest data when setting alerts." />
    <BilingualDataTable columns={[["Field", "字段"], ["Description", "说明"]]} rows={[
      ["ticker", ["Stock symbol", "股票代码"]],
      ["snapshot_date", ["Date of this calendar update", "这份日历的更新日期"]],
      ["report_date", ["earnings: expected report date; dividends: shareholder record date in the source schema", "earnings：预计财报发布日期；dividends：来源命名的股权登记日"]],
      ["report_time", ["Expected release time, such as BEFORE_MARKET", "预计发布时间，例如 BEFORE_MARKET 表示盘前"]],
      ["estimate", ["EPS estimate, when available", "每股收益预期，可能为空"]],
      ["declaration_date", ["Dividend declaration date", "分红宣告日"]],
      ["dividend_date", ["Source dividend-event date; see dividend field notes", "来源股息事件日期，见下方字段说明"]],
      ["payment_date", ["Dividend payment date", "分红支付日"]],
      ["dividend", ["Cash dividend per share as supplied; this capture does not include currency", "来源提供的每股现金分红；当前采集不含币种"]],
    ]} />
    <DocDesc zh="snapshot_date 是日历的更新日期，report_date 才是公司预计发布财报的日期。例如，10 月 14 日更新的日历可以包含 10 月 21 日的财报安排。字段为空表示暂未提供，请勿当作零。" en="snapshot_date is the calendar update date; report_date is the company's expected earnings date. For example, an October 14 update may include an October 21 report. Null means unavailable, not zero." />
    <p>{isZh ? "股息字段说明：dividends 的 report_date 对应股权登记日，保留了来源的字段名；不是财报日。dividend_date 为来源的股息事件日期，payment_date 为支付日。来源未在此记录中独立标明所有特殊分红的除息规则，请以公司公告为准。" : "Dividend fields: report_date is the shareholder record date, retaining the source's name; it is not an earnings date. dividend_date is the source dividend-event date and payment_date is payment date. This record does not independently establish ex-date rules for every special distribution; check the issuer notice."}</p>
    <p>{isZh ? "当前记录不提供 currency、source_updated_at 或 confirmed/cancelled 状态，也没有另一个完整现金股息接口。缺字段表示本接口没有这项信息；null 表示该记录未提供值，不代表零或已确认。snapshot_date 也不是公告发布时间。因此不能把它单独当作已验证、完整的期权定价现金流日程。" : "These captures do not supply currency, source_updated_at or confirmed/cancelled status; there is no separate full cash-dividend endpoint. An absent field is unavailable from this API; null is unavailable for that record, not zero or confirmation. snapshot_date is not the announcement timestamp. This feed alone is not a verified complete cash-flow schedule for option pricing."}</p>
    <p><a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://github.com/QuantConnect/Lean.DataSource.EODHD/blob/master/EODHDUpcomingDividends.cs" target="_blank" rel="noopener noreferrer">Dividend source field definitions</a></p>
    <details><summary>{heading("Record identifiers", "记录标识")}</summary><p>{isZh ? "bundle 标识数据版本，row_id 是该版本内的行号。保存结果时保留这两个值和原始 payload 即可。" : "bundle identifies a data version and row_id identifies a row within it. Keep both with the original payload."}</p></details>

    <h2 id="eodhd-history" className="display-title">{heading("Query event calendar", "查询事件日历")}</h2>
    <EndpointBadge method="GET / POST" path="/v1/events/eodhd/history" />
    <DocDesc zh="查询指定采集日期收录的财报、分红或拆股记录。start/end 按 snapshot_date 筛选，不按事件日期，也不表示当天新增或变更。单日响应不承诺包含该时点所有已公告的未来事件。" en="Read records captured on selected source dates. start/end filter snapshot_date, not event dates or changes made that day. A daily result does not promise every future event announced by that time." />
    <ParamTable rows={[
      { name: "dataset", type: "string", required: false, desc: "earnings (default), dividends or splits", zh: "earnings（财报，默认）、dividends（分红）或 splits（拆股）" },
      { name: "start / end", type: "date", required: false, desc: "Calendar update dates, inclusive. Use YYYY-MM-DD. Without symbols, select at most 7 days.", zh: "日历更新日期，包含起止日期，格式 YYYY-MM-DD。不指定股票时，最多查询 7 天。" },
      { name: "symbols", type: "string", required: false, desc: "Up to 100 comma-separated symbols, e.g. AAPL,MSFT", zh: "股票代码，逗号分隔，最多 100 只，例如 AAPL,MSFT" },
      { name: "limit", type: "integer", required: false, desc: "Records per page. Default and maximum: 500.", zh: "每页记录数，默认及最大值为 500。" },
      { name: "offset", type: "integer", required: false, desc: "Starting record, default 0. Use next_offset for the next page.", zh: "从第几条记录开始，默认 0。下一页使用返回的 next_offset。" },
      { name: "snapshot", type: "string", required: false, desc: "Selection token returned by history. Reuse it for subsequent pages.", zh: "历史查询返回的版本选择标记，后续分页时原样传回。" },
      { name: "versions", type: "string", required: false, desc: "latest (default) or all preserved versions", zh: "latest（默认）或 all（所有保留版本）" },
      { name: "bundle", type: "string", required: false, desc: "Optional data version from coverage. Use it to keep pages on the same version.", zh: "可选数据版本，从覆盖范围接口获取。分页时可固定同一版本。" },
    ]} />
    <h3>{heading("Request example", "请求示例")}</h3>
    <DocDesc zh="以下示例查询 2026-10-14 更新的财报日历。使用时请换成覆盖范围接口返回的最新日期。" en="This example reads the earnings calendar updated on 2026-10-14. Replace the date with the latest date returned by coverage." />
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/events/eodhd/history" \\
  -H "Authorization: Bearer $LEANDATA_TOKEN" \\
  --data-urlencode "dataset=earnings" \\
  --data-urlencode "start=2026-10-14" \\
  --data-urlencode "end=2026-10-14" \\
  --data-urlencode "limit=100"`}</pre>
    <h3>{heading("Response example", "响应示例")}</h3>
    <p>{heading("Values are illustrative.", "以下数值仅作示意。")}</p>
    <pre className="code">{`{
  "count": 1,
  "truncated": false,
  "next_offset": null,
  "data": [
    {
      "bundle": "<data version>",
      "row_id": 0,
      "payload": {
        "dataset": "earnings",
        "ticker": "ABT",
        "snapshot_date": "2026-10-14",
        "report_date": "2026-10-21",
        "report_time": "BEFORE_MARKET"
      }
    }
  ]
}`}</pre>
    <DocDesc zh="truncated 为 true 时还有下一页，同时传回 snapshot，并将 next_offset 填入 offset；其他参数保持不变。默认每个更新日期只返回最新采集版本；需要全部版本时传 versions=all。为空的结果只表示所选范围没有记录。" en="When truncated is true, reuse snapshot and pass next_offset as offset with unchanged filters. Each update date uses its latest capture by default; use versions=all for preserved versions. An empty result means no records were returned for the selected range." />
    <h3>{heading("Find all captured observations for a stock", "查一只股票已收录的记录")}</h3>
    <p>{isZh ? "先查 coverage，再用 symbols 和明确的采集日期范围取历史。分页时固定 snapshot 或 bundle；读完后按 dataset 选择 report_date、dividend_date 或 split_date 筛选未来事件。同一事件可能多次出现或修订，请保留采集日期和版本，不能把较早记录自动当作今天仍有效，也不能据此补成完整日历。当前没有按事件日期筛选或返回完整当前日历的独立接口。" : "Check coverage, then request history with symbols and explicit capture-date bounds. Pin snapshot or bundle across pages. After reading all pages, filter future events using report_date, dividend_date or split_date for the selected dataset. Repeated observations and revisions can occur; retain capture dates and versions. Do not automatically carry old observations into today's calendar. There is no separate event-date filter or complete-current-calendar endpoint."}</p>
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/events/eodhd/history" \\
  -H "Authorization: Bearer $LEANDATA_TOKEN" \\
  --data-urlencode "dataset=dividends" \\
  --data-urlencode "symbols=PG,MSFT" \\
  --data-urlencode "start=2026-10-09" \\
  --data-urlencode "end=2026-10-16" \\
  --data-urlencode "limit=500"`}</pre>
    <details><summary>{heading("Limits and delivery options", "查询限制与交付选项")}</summary>
      <p>{isZh ? "建议始终传入 start 和 end。省略日期时，不指定股票默认最近 7 天，指定股票默认最近 31 天。offset 最大为 100000，超过时请缩小日期或股票范围。此接口不支持 fields 字段筛选，也不支持 cache-only 或 upstream-only。日期参数使用 start/end，不使用 start_date/end_date。" : "Always send start and end. Without dates, requests without symbols default to the latest 7 days; requests with symbols default to 31 days. offset is capped at 100000; narrow the date or symbol range if needed. fields, cache-only and upstream-only are unsupported. Use start/end, not start_date/end_date."}</p>
      <p>{isZh ? "接口默认直接返回 JSON。需要签名下载时，请参阅 " : "The API returns JSON directly by default. For optional signed downloads, see "}<a href={docArticlePath("market-overview", "response-delivery")}>{heading("response delivery", "响应交付说明")}</a>。</p>
    </details>

    <h2 id="eodhd-coverage" className="display-title">{heading("Check data coverage", "查询数据范围")}</h2>
    <EndpointBadge method="GET / POST" path="/v1/events/eodhd/coverage" />
    <DocDesc zh="查看各数据集可查询的日期、记录数量和版本。首次接入或检查数据是否更新时，先调用这个接口。" en="Check available dates, record counts and data versions. Call this endpoint when getting started or checking for a new update." />
    <ParamTable rows={[
      { name: "dataset", type: "string", required: false, desc: "earnings (default), dividends or splits", zh: "earnings（默认）、dividends 或 splits" },
      { name: "bundle", type: "string", required: false, desc: "Optional: look up a single data version", zh: "可选：仅查询指定数据版本" },
    ]} />
    <pre className="code">{`curl --get "https://api.leandata.uk/v1/events/eodhd/coverage" \\
  -H "Authorization: Bearer $LEANDATA_TOKEN" \\
  --data-urlencode "dataset=earnings"`}</pre>
    <BilingualDataTable columns={[["Response field", "返回字段"], ["Description", "说明"]]} rows={[
      ["data[].first_date", ["Earliest calendar update date in this version", "该版本最早的日历更新日期"]],
      ["data[].last_date", ["Latest calendar update date in this version", "该版本最新的日历更新日期"]],
      ["data[].rows", ["Number of event records", "事件记录数"]],
      ["data[].bundle", ["Data version to use in history requests", "可用于查询事件日历的数据版本"]],
    ]} />
    <DocDesc zh="使用 daily_coverage.latest_capture_date 获取最新采集日期，包括返回空结果的日期；latest_nonempty_date 仅表示最近有记录的日期。不能把采集为空解释为上游没有事件。这个接口不分页，日期和股票筛选条件不会限制它的结果。" en="Use daily_coverage.latest_capture_date for the latest capture date, including empty captures. latest_nonempty_date is the latest date with records. An empty capture does not prove no upstream events. Coverage is not paginated and is not filtered by history dates or symbols." />
    <h3>{heading("What coverage proves", "覆盖结果能证明什么")}</h3>
    <p>{isZh ? "bundle 可查询，表示该批采集内容已提交并可读取；daily_coverage.by_date 给出所选日期、版本与记录数。truncated=false、next_offset=null 只表示当前筛选的分页结束。这些都不证明某只股票的全部已公告事件已收录。当前没有按股票验证事件完整性、预期股票池或每日全量发布完成的字段。" : "A queryable bundle has committed captured contents. daily_coverage.by_date identifies the selected dates, versions and row counts. truncated=false and next_offset=null mean only that pagination ended for the filters used. None proves that every announced event for a stock was captured. Per-stock event completeness, an expected universe and a daily full-calendar completion marker are not supplied."}</p>
    <p>{isZh ? "06:00 美西时间是预计开始更新，不是完成时间。判断有无新数据请比较 latest_capture_date 和对应 bundle；日期未推进、空采集与来源抓取失败是不同情况。只凭当前接口不能证明当天上游全量更新已完成。" : "06:00 Pacific is the expected update start, not completion. Compare latest_capture_date and its bundle for a new capture. An unchanged date, an empty capture and a source collection failure are different states. This API alone cannot certify completion of the day's full upstream calendar."}</p>

  </DocContent>;
}

function MorningstarFundamentalsBody({ articleId } = {}) {
  const isZh = useCurrentLanguage() === "zh";
  const metrics = [
    [isZh ? "估值比率" : "Valuation ratios", "market_cap · pe_ratio · pb_ratio · ps_ratio · ev_to_ebitda · dividend_yield · earning_yield"],
    [isZh ? "盈利能力" : "Profitability", "roe · roa · gross_margin · operating_margin · net_margin"],
    [isZh ? "偿债与杠杆" : "Liquidity & leverage", "current_ratio · debt_to_equity"],
    [isZh ? "利润表指标" : "Income statement", "total_revenue · operating_income · net_income · ebitda"],
    [isZh ? "现金流指标" : "Cash flow", "operating_cash_flow · free_cash_flow · capital_expenditure"],
    [isZh ? "资产负债表" : "Balance sheet", "total_assets · total_liabilities · cash_and_equivalents · stockholders_equity"],
    [isZh ? "参考行情" : "Reference market fields", "adjusted_price · dollar_volume · volume"],
  ];
  return (
    <DocContent articleId={articleId} style={{ maxWidth: 860, margin: "0 auto" }}>
      <FinancialSourceSelector docAlwaysVisible active="morningstar" />

      <ProviderHero
        id="morningstar-overview"
        provider="morningstar"
        eyebrow={isZh ? "基本面数据源 · Premium" : "Fundamentals provider · Premium"}
        title="Morningstar Fundamentals"
        zhTitle="Morningstar 财务基本面"
        en="Daily US equity fundamentals dataset covering S&P 500, Nasdaq-100, and popular equities. Preserves source nulls, reporting availability dates, and revision rules."
        zh="覆盖标普 500、纳斯达克 100 及热门美股的日度基本面数据集。保留源端真实空值、财报公布日时序与修订规则。"
        chips={isZh ? ["日度快照", "64 个财务指标", "标普与纳指成分池", "无前填", "Premium"] : ["Daily snapshots", "64 financial metrics", "SPX & NDX scope", "No forward-fill", "Premium"]}
        alt="Morningstar provider logo"
      />
      <DailyFinancialRefresh />
      <p className="callout" style={{ marginBottom: 22 }}>
        {isZh ? (
          <>推荐使用 <strong>日度财报历史接口</strong>，一次查询历史归档和最近更新，字段名统一。实际日期、股票数量与缺失情况请查日度覆盖接口；原始 v3、native 和旧版 v1 保留各自的归档范围。</>
        ) : (
          <>Recommended: <strong>daily financial history</strong> combines the historical archive and recent updates in one query with consistent fields. Check daily coverage for actual dates, observed stocks and gaps. Original v3, native and legacy v1 retain their archive boundaries.</>
        )}
      </p>

      <h2 id="morningstar-daily-history" className="display-title">{isZh ? "日度财报历史" : "Daily financial history"}</h2>
      <EndpointBadge method="GET / POST" path="/v1/fundamentals/morningstar/daily/history" />
      <DocDesc zh="一次查询某只股票一段时间内的营收、利润、资产和估值指标。接口自动读取历史归档及最近更新，每只股票每天返回一行；没有数据的日期保持缺失。需要 Premium。" en="Query revenue, earnings, assets and valuation metrics across a date range. The endpoint reads the historical archive and recent updates and returns one row per stock and day. Missing dates remain missing. Requires Premium." />
      <DailyFinancialRefresh />
      <ParamTable rows={[
        { name: "symbols / sids", type: "string", required: false, desc: "Up to 100 ticker aliases or exact QC SIDs. Ambiguous tickers require a SID.", zh: "最多 100 个股票代码或 QC SID。代码对应多个身份时，请改用 SID。" },
        { name: "start / end", type: "date", required: false, desc: "Inclusive daily dates. Without stock filters, request at most 7 days.", zh: "日度数据日期，包含起止日期。不指定股票时，最多查询 7 天。" },
        { name: "fields", type: "string", required: false, desc: "Comma-separated field names; defaults to all 64 fields.", zh: "需要的字段，逗号分隔，默认返回全部 64 项。" },
        { name: "limit", type: "integer", required: false, desc: "Records per page, up to 500.", zh: "每页记录数，最多 500。" },
        { name: "snapshot / offset", type: "string / integer", required: false, desc: "For the next page, reuse snapshot and pass next_offset as offset. Keep filters unchanged and use the first response request.start/end.", zh: "下一页同时传回 snapshot 和 next_offset（作为 offset），其他筛选条件保持不变。日期使用首次响应 request.start/end。" },
      ]} />
      <pre className="code">{`curl --get "https://api.leandata.uk/v1/fundamentals/morningstar/daily/history" \\
  -H "Authorization: Bearer $LEANDATA_TOKEN" \\
  --data-urlencode "symbols=AAPL" \\
  --data-urlencode "start=2026-09-25" \\
  --data-urlencode "end=2026-10-16" \\
  --data-urlencode "fields=market_cap,total_revenue,net_income"`}</pre>
      <h3>{isZh ? "响应示例" : "Response example"}</h3>
      <p>{isZh ? "以下记录仅作格式示意。" : "Illustrative record format."}</p>
      <pre className="code">{JSON.stringify({ row_count: 1, truncated: false, next_offset: null, snapshot: "<selection token>", rows: [{ date: "2026-10-15", qc_sid: "AAPL R735QTJ8XC9X", symbol: "AAPL", values: { market_cap: 4820749537600, total_revenue: 416161000000, net_income: null }, status: { market_cap: "O", total_revenue: "O", net_income: "M" }, source: { kind: "native_capture", bundle: "<source version>" } }] }, null, 2)}</pre>
      <DocDesc zh="values 始终是按字段名索引的对象，值为数字或 null。symbol 是归档对照表中的显示代码，qc_sid 是稳定身份；原始代码见 source_symbol（如有）。每行 source 标明来自历史归档还是新采集，source_dates 保留原日期。" en="values is always an object keyed by field name, containing numbers or null. symbol is the display ticker from the archive reference map; qc_sid is the stable identity. source_symbol preserves the captured label when present. Each row's source identifies historical or recent data; source_dates retains the original dates." />
      <details><summary>{isZh ? "版本与缺失值" : "Versions and missing data"}</summary><p>{isZh ? "默认选择每个 SID、日期最近一次已提交的采集记录。新记录整行覆盖旧记录，不从另一版本补字段。历史入库状态、披露日期及新采集的缺失/零值状态会保留；这不等于严格的历史时点认证。更多版本请使用原始 native 接口。" : "The latest committed capture is selected per SID and date. A new row replaces the old row without filling fields from another version. Original admission/file dates and missing/zero status are retained; strict point-in-time certification is not implied. Use the raw native endpoint for preserved versions."}</p></details>

      <h2 id="morningstar-daily-coverage" className="display-title">{isZh ? "日度覆盖与缺失" : "Daily coverage and gaps"}</h2>
      <EndpointBadge method="GET / POST" path="/v1/fundamentals/morningstar/daily/coverage" />
      <DocDesc zh="传入相同的股票和日期，检查哪些日期有数据、历史归档与新采集各自覆盖哪里，以及最近一天各字段缺多少。最多查询 366 天的日期跨度。" en="Use the same stocks and dates to check observed dates, the coverage of each source, and field missingness on the latest captured day. Date windows allow at most 366 elapsed days." />
      <pre className="code">{`curl --get "https://api.leandata.uk/v1/fundamentals/morningstar/daily/coverage" \\
  -H "Authorization: Bearer $LEANDATA_TOKEN" \\
  --data-urlencode "symbols=AAPL" \\
  --data-urlencode "start=2026-09-25" \\
  --data-urlencode "end=2026-10-16"`}</pre>
      <BilingualDataTable columns={[["Field", "字段"], ["Meaning", "含义"]]} rows={[
        ["observed_dates", ["Dates with records", "有记录的日期"]],
        ["sources", ["Dates and observed stock counts for each source", "各来源的日期与实际股票数"]],
        ["unobserved_weekdays", ["Weekdays without records; may include market holidays", "没有记录的工作日，可能包含休市日"]],
        ["latest_native_day.missing_by_field", ["Null count for each field on the latest captured day", "最近一个采集日各字段的缺失数量"]],
        ["unresolved_symbols", ["Requested tickers that could not be resolved", "无法解析的请求代码"]],
      ]} />
      <DocDesc zh="未提供经过核对的预期股票名单时，股票覆盖率保持 null，不把实际返回数量当作 100% 覆盖。工作日缺记录也不一定是故障，应结合休市日和上市状态判断。" en="Without a verified expected stock list, stock_coverage_ratio remains null. Returned stocks do not prove 100% coverage. Missing weekdays may also reflect market holidays or listing availability." />

      <section id="morningstar-v3" style={{ borderTop: "1px solid var(--rule)", paddingTop: 26, marginBottom: 34 }}>
        <div className="eyebrow" style={{ marginBottom: 8 }}>{isZh ? "v3 · 数据集概览" : "v3 · Dataset summary"}</div>
        <h3 className="display-title" style={{ fontSize: 30, margin: "0 0 10px" }}>{isZh ? "v3 核心数据集" : "Morningstar v3 Dataset"}</h3>
        <BilingualDataTable
          columns={[["Property", "属性"], ["Value", "取值"]]}
          rows={[
            ["Start date", ["2011-01-03", "2011-01-03"]],
            ["Asset coverage", ["~898 US equities (S&P 500 + Nasdaq-100 + hot stocks; no ETFs, ADRs)", "约 898 只美股（标普 500 + 纳指 100 + 热门股票；不含 ETF、ADR）"]],
            ["Tracked fields", ["64 financial metrics + company reference block", "64 个财务指标 + 基础档案字段"]],
            ["Data density", ["Sparse (source nulls preserved; no imputation)", "稀疏存储（保留真实空值，不自动填充）"]],
            ["Resolution", ["Daily (reporting period date)", "日度快照（财报公布日）"]],
            ["Timezone", ["New York (ET)", "美东时间 (New York)"]],
            ["Precision", ["Double precision (Float64)", "双精度浮点数 (Float64)"]],
            ["PIT rule", ["Field admission codes retained; not certified strict PIT", "保留字段入库状态，未认证严格历史时点"]],
          ]}
        />
        <div className="callout" style={{ marginBottom: 18, marginTop: 14 }}>
          {isZh ? (
            <>
              <strong>指数成分调整说明：</strong>标普 500 与纳斯达克 100 历史成分基于开源社区维护的数据集（<a href="https://github.com/fja05680/sp500" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>fja05680/sp500 ↗</a> 及 <a href="https://github.com/jmccarrell/n100tickers" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>jmccarrell/n100tickers ↗</a>）。指数会定期进行成分轮动，某只股票若被调出指数，其数据覆盖即在调出日终止，此为正常的成分变动而非数据缺失。如需区分调出与退市，可查看 <code>delisting_date</code> 与 <code>company_status</code> 字段。
            </>
          ) : (
            <>
              <strong>Index Rebalancing Note:</strong> Historical constituents for S&amp;P 500 and Nasdaq-100 are derived from community-maintained datasets (<a href="https://github.com/fja05680/sp500" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>fja05680/sp500 ↗</a> and <a href="https://github.com/jmccarrell/n100tickers" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>jmccarrell/n100tickers ↗</a>). Constituents rotate over time; when a stock is removed from an index, data coverage ends on that date. This reflects index rebalancing, not missing data. To distinguish removal from delisting, check <code>delisting_date</code> and <code>company_status</code>.
            </>
          )}
        </div>
        <h3 className="display-title" style={{ fontSize: 24, margin: "22px 0 10px" }}>{isZh ? "财务指标分类" : "Financial Metrics"}</h3>
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? (
            "涵盖单季度（3M）与滚动 12 个月（TTM）报表数据（利润表、资产负债表、现金流量表）、日度估值与盈利比率（市盈率、市净率等），以及市值与股本等基础档案。缺失值严格保持为空，不进行插值或填充。"
          ) : (
            "Includes quarterly (3M) and trailing 12-month (TTM) statements (income, balance sheet, cash flow), daily valuation and profitability ratios (P/E, P/B, etc.), and market cap/shares outstanding. Missing values strictly remain null with no forward-fill or imputation."
          )}
        </p>
        <h3 className="display-title" style={{ fontSize: 24, margin: "22px 0 10px" }}>{isZh ? "公司基础档案" : "Company Reference Attributes"}</h3>
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? (
            "每条记录附带股票代码、行业分类、上市退市状态、财报周期等元数据，便于行业中性化与股票池筛选："
          ) : (
            "Each record includes metadata such as ticker, industry classification, listing/delisting status, and fiscal period anchors for sector neutralization and universe filtering:"
          )}
        </p>
        <BilingualDataTable
          columns={[["Attribute", "属性"], ["Meaning", "含义"]]}
          rows={[
            ["qc_ticker", ["Tradable US ticker (e.g. AAPL)", "可交易美股代码（如 AAPL）"]],
            ["qc_sid", ["Security identifier", "证券 ID"]],
            ["cik", ["SEC CIK number", "SEC 监管编号"]],
            ["company_status", ["Listing status", "上市状态"]],
            ["currency", ["Reporting currency", "报告币种"]],
            ["delisting_date", ["Delisting date, if applicable", "退市日期（如有）"]],
            ["fiscal_year_end", ["Fiscal year-end month/day", "财年截止日"]],
            ["ipo_date", ["IPO date", "IPO 日期"]],
            ["is_primary_share", ["Primary share class flag", "主上市份额标识"]],
            ["sector_code", ["Morningstar sector code (11 sectors)", "行业大类代码（11 类）"]],
            ["industry_group_code", ["Morningstar industry group code (51 groups)", "行业组代码（51 组）"]],
            ["industry_code", ["Detailed industry code (126 industries)", "细分行业代码（126 类）"]],
            ["financial_period_ending_3m / _12m", ["Statement period ending date", "财报所属期截止日"]],
            ["earning_period_ending_3m", ["Earnings period ending date", "业绩所属期截止日"]],
          ]}
        />
        <h3 className="display-title" style={{ fontSize: 24, margin: "22px 0 10px" }}>{isZh ? "行业分类层级" : "Industry Classification"}</h3>
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? (
            "遵循 Morningstar 三级行业分类标准：11 个行业大类、51 个行业组、126 个细分行业。"
          ) : (
            "Structured by Morningstar's three-tier hierarchy: 11 sectors, 51 industry groups, and 126 detailed industries."
          )}
        </p>
        <BilingualDataTable
          columns={[["Sector", "行业大类"], ["Industry Groups", "包含行业组"]]}
          rows={[
            [["101 Basic Materials (33)", "101 基础材料 (33 家)"], ["10110 (5) · 10120 (3) · 10130 (16) · 10150 (7) · 10160 (2)", "10110 (5) · 10120 (3) · 10130 (16) · 10150 (7) · 10160 (2)"]],
            [["102 Consumer Cyclical (107)", "102 非必需消费 (107 家)"], ["10200 (19) · 10220 (4) · 10230 (5) · 10240 (10) · 10250 (11) · 10260 (2) · 10270 (8) · 10280 (29) · 10290 (19)", "10200 (19) · 10220 (4) · 10230 (5) · 10240 (10) · 10250 (11) · 10260 (2) · 10270 (8) · 10280 (29) · 10290 (19)"]],
            [["103 Financial Services (99)", "103 金融服务 (99 家)"], ["10310 (18) · 10320 (22) · 10330 (19) · 10340 (28) · 10360 (12)", "10310 (18) · 10320 (22) · 10330 (19) · 10340 (28) · 10360 (12)"]],
            [["104 Real Estate (44)", "104 房地产 (44 家)"], ["10410 (2) · 10420 (42)", "10410 (2) · 10420 (42)"]],
            [["205 Consumer Defensive (49)", "205 必需消费 (49 家)"], ["20510 (3) · 20520 (5) · 20525 (27) · 20540 (1) · 20550 (9) · 20560 (4)", "20510 (3) · 20520 (5) · 20525 (27) · 20540 (1) · 20550 (9) · 20560 (4)"]],
            [["206 Healthcare (101)", "206 医疗健康 (101 家)"], ["20610 (15) · 20620 (18) · 20630 (10) · 20645 (10) · 20650 (31) · 20660 (12) · 20670 (5)", "20610 (15) · 20620 (18) · 20630 (10) · 20645 (10) · 20650 (31) · 20660 (12) · 20670 (5)"]],
            [["207 Utilities (33)", "207 公用事业 (33 家)"], ["20710 (3) · 20720 (30)", "20710 (3) · 20720 (30)"]],
            [["308 Communication Services (51)", "308 通信服务 (51 家)"], ["30810 (11) · 30820 (29) · 30830 (11)", "30810 (11) · 30820 (29) · 30830 (11)"]],
            [["309 Energy (49)", "309 能源 (49 家)"], ["30910 (49)", "30910 (49)"]],
            [["310 Industrials (113)", "310 工业制造 (113 家)"], ["31010 (18) · 31020 (16) · 31030 (2) · 31040 (16) · 31050 (5) · 31060 (3) · 31070 (31) · 31080 (19) · 31090 (3)", "31010 (18) · 31020 (16) · 31030 (2) · 31040 (16) · 31050 (5) · 31060 (3) · 31070 (31) · 31080 (19) · 31090 (3)"]],
            [["311 Technology (130)", "311 信息技术 (130 家)"], ["31110 (67) · 31120 (32) · 31130 (31)", "31110 (67) · 31120 (32) · 31130 (31)"]],
          ]}
        />
        <div className="callout" style={{ marginBottom: 18, marginTop: 14 }}>
          {isZh ? (
            <>
              <strong>数据状态码说明：</strong>仅在详情模式（<code>detail=true</code>）下返回。0 为有效入库数据；1 为源端未披露；2 为披露日晚于快照日（为避免未来函数剔除）；3 为财报缺少有效披露日；4 为历史直连数据。仅状态码为 0 或 4 时返回数值，其余返回空值（null）。
            </>
          ) : (
            <>
              <strong>Data Status Codes:</strong> Returned only when <code>detail=true</code>. 0: Valid admitted data; 1: Unobserved by source; 2: Filing date after snapshot date (excluded to prevent lookahead bias); 3: Missing filing date; 4: Legacy direct data. Values returned only for codes 0 and 4; others return null.
            </>
          )}
        </div>

        <div className="eyebrow" style={{ marginBottom: 8 }}>{isZh ? "接口 · 历史数据" : "History Endpoint · v3"}</div>
        <EndpointBadge method="GET" path="/v1/fundamentals/morningstar/v3/history" />
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? (
            "查询日度历史基本面。默认返回标准宽表；传入 detail=true 返回包含状态码与披露日的明细长表。"
          ) : (
            "Query daily historical fundamentals. Returns wide format by default, or detailed long rows with status codes and filing dates (detail=true)."
          )}
        </p>
        <ParamTable rows={[
          { name: "symbol / symbols", type: "string", required: false, desc: "Comma-separated US stock tickers; up to 100.", zh: "逗号分隔的美股代码，最多 100 个。" },
          { name: "start / end", type: "date", required: false, desc: "Date range in YYYY-MM-DD; defaults to last 30 calendar days.", zh: "起止日期（YYYY-MM-DD）；默认最近 30 天。" },
          { name: "fields", type: "string", required: false, desc: "Comma-separated list of metrics; defaults to all 64 fields.", zh: "逗号分隔的财务指标列表，默认返回全部 64 个指标。" },
          { name: "detail", type: "boolean", required: false, desc: "Whether to return detailed long rows with status codes and filing dates. Default false.", zh: "是否返回详情长表（包含数值、状态码与披露日）。默认 false。" },
          { name: "limit", type: "integer", required: false, desc: "Maximum number of rows; default 5,000, max 10,000.", zh: "返回记录条数限制，默认 5,000，上限 10,000。" },
        ]} />
        <pre className="code" style={{ marginBottom: 18 }}>{`curl -sS \
  'https://leandata.uk/v1/fundamentals/morningstar/v3/history?symbols=AAPL,MSFT&fields=market_cap,pe_ratio,net_income_3m&start=2026-09-24&end=2026-09-25&limit=4' \
  -H 'Authorization: Bearer YOUR_TOKEN'`}</pre>
        <pre className="code" style={{ marginBottom: 26 }}>{`{
  "schema": "morningstar_fundamentals_history_v3",
  "store": "ms-v3-ff-20261006",
  "row_count": 4,
  "rows": [
    { "date": "2026-09-25", "symbol": "AAPL", "market_cap": 4902476945600,
      "pe_ratio": 39.113532, "net_income_3m": 29789000000 },
    { "date": "2026-09-25", "symbol": "MSFT", "market_cap": 3697401866333,
      "pe_ratio": 28.755989, "net_income_3m": 35766000000 }
  ]
}`}</pre>
        <div className="eyebrow" style={{ marginBottom: 8 }}>{isZh ? "接口 · 覆盖统计" : "Coverage Endpoint · v3"}</div>
        <EndpointBadge method="GET" path="/v1/fundamentals/morningstar/v3/coverage" />
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? (
            "返回快照版本、总记录数（约 1.78 亿条）、覆盖起止日期及各年份成分股数量统计。"
          ) : (
            "Returns snapshot version, total records (~178M), date span, and constituent counts by year."
          )}
        </p>
        <pre className="code" style={{ marginBottom: 18 }}>{`curl -sS 'https://leandata.uk/v1/fundamentals/morningstar/v3/coverage' \
  -H 'Authorization: Bearer YOUR_TOKEN'`}</pre>
        <pre className="code">{`{
  "schema": "morningstar_fundamentals_coverage_v3",
  "totals": { "snapshot": "ms-v3-ff-20261006", "files": "32", "rows": "178228424" },
  "span": { "min_date": "2011-01-03", "max_date": "2026-09-28", "symbols": "898" },
  "slots": [ { "slot": "net_income_3m", "family": "companion_v3", "period": "3m" }, ... ]
}`}</pre>
        <p className="callout" style={{ marginTop: 18 }}>
          {isZh ? (
            <>工程说明：v1 接口冻结在旧表；v3 读取独立长表存储（快照 <code>ms-v3-ff-20261006</code>），按主上市份额去重。单次请求不全量计算 1.78 亿行的空值率。</>
          ) : (
            <>Engineering note: v1 stays frozen on the legacy table; v3 reads the independent long-format store (snapshot <code>ms-v3-ff-20261006</code>) deduplicated by primary share. Per-metric null rates over 178M rows are not computed per request.</>
          )}
        </p>
      </section>

      <h3 id="morningstar-pit" className="display-title" style={{ fontSize: 30, margin: "0 0 10px" }}>
        {isZh ? "时点数据概念（PIT 说明）" : "What is point-in-time data?"}
      </h3>
      <DocDesc
        zh="PIT（Point-in-Time）数据要求在回测某个历史日期时，仅使用当时已知的信息与实际成分，避免未来函数与幸存者偏差。"
        en="Point-in-time (PIT) data ensures historical backtests use only information that was known at that date, preventing lookahead and survivorship bias."
      />
      <ProviderFeatures items={[
        [[isZh ? "可用时点" : "Availability timing"], [isZh ? "数值只有在披露可用后才能进入回测，不能仅因财报期结束就提前使用。" : "A value belongs to a backtest only after it became available, not merely because its fiscal period ended."]],
        [[isZh ? "修订时点" : "Revision timing"], [isZh ? "后续重述不能替换更早日期已获知的内容。" : "A later restatement must not silently replace what an investor knew on an earlier date."]],
        [[isZh ? "股票池时点" : "Universe timing"], [isZh ? "历史股票池应反映当时实际成分，而非仅包含存续至今的公司。" : "Historical universe reflects constituents present on each date, not just today's survivors."]],
        [[isZh ? "核心意义" : "Why it matters"], [isZh ? "缺少时点控制会引入未来信息与幸存者偏差，显著虚增回测收益。" : "Without PIT controls, look-ahead and survivorship bias can materially overstate backtests."]],
      ]} />

      <div className="provider-note">
        {isZh ? (
          <>
            <strong>v1 历史归档边界说明：</strong>股票池基于旧版 SPY + QQQ 集合，存在幸存者偏差。<code>date</code> 为披露可用日，非财报所属期截止日。
          </>
        ) : (
          <>
            <strong>v1 Historical Archive Scope:</strong> Based on legacy SPY + QQQ set with survivorship bias. <code>date</code> reflects reporting availability date, not fiscal period end.
          </>
        )}
      </div>

      <ProviderStats items={[
        ["847,954", isZh ? "去重逻辑行数" : "deduplicated logical rows", isZh ? "去重逻辑行数" : "deduplicated logical rows"],
        ["550", isZh ? "标的数量" : "symbols in dataset scope", isZh ? "标的数量" : "symbols in dataset scope"],
        ["1,682", isZh ? "不同可用日期" : "distinct availability dates", isZh ? "不同可用日期" : "distinct availability dates"],
        ["2020-01-02 → 2026-09-25", isZh ? "v1 归档区间（已冻结）" : "v1 window (frozen)", isZh ? "v1 归档区间（已冻结）" : "v1 window (frozen)"],
      ]} />

      <h3 id="morningstar-processing" className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>
        {isZh ? "去重与数据处理（旧版 v1）" : "Deduplication and processing"}
      </h3>
      <ProviderFlow items={[
        [[isZh ? "归一化键" : "Normalize key"], isZh ? "以代码 + 可用日期作为逻辑主键" : "Use symbol + availability date as logical key", isZh ? "以代码 + 可用日期作为逻辑主键" : "Use symbol + availability date as logical key"],
        [[isZh ? "识别版本" : "Resolve versions"], isZh ? "识别同一逻辑观测的多版本记录" : "Identify physical versions of the same logical observation", isZh ? "识别同一逻辑观测的多版本记录" : "Identify physical versions of the same logical observation"],
        [[isZh ? "选取最新" : "Select latest"], isZh ? "每个标的/日期返回最新一条记录" : "Return one latest logical row per symbol/date", isZh ? "每个标的/日期返回最新一条记录" : "Return one latest logical row per symbol/date"],
        [[isZh ? "保持语义" : "Preserve meaning"], isZh ? "源端数值、空值及前填逻辑不变" : "Keep source values, nulls, and fill-forward unchanged", isZh ? "源端数值、空值及前填逻辑不变" : "Keep source values, nulls, and fill-forward unchanged"],
      ]} />

      <ProviderFeatures items={[
        [[isZh ? "确定性去重" : "Deterministic deduplication"], [isZh ? "最新视图将重复物理行折叠为一条唯一逻辑观测。" : "The latest view collapses repeated physical rows into one logical observation."]],
        [[isZh ? "修订感知" : "Revision-aware selection"], [isZh ? "同一记录存在多个版本时，返回最新纳入的版本。" : "If the same logical key has multiple versions, the latest admitted version is returned."]],
        [[isZh ? "保持源端真实" : "No value rewriting"], [isZh ? "API 不进行缩尾、插值或前向填充，缺失值不转为零。" : "The API does not winsorize, interpolate, forward-fill, or convert missing metrics to zero."]],
        [[isZh ? "前向填充披露" : "Source fill-forward disclosed"], [isZh ? "连续相同数值可能来自源端披露习惯，不代表新增披露。" : "Repeated daily values may reflect provider source fill-forward, not new filings."]],
      ]} />

      <h3 className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>
        {isZh ? "指标分组（旧版 v1）" : "Legacy Metric Groups (v1)"}
      </h3>
      <div style={{ display: "grid", gap: 8, marginBottom: 28 }}>
        {metrics.map(([group, fields]) => (
          <div key={group} style={{ borderTop: "1px solid var(--rule)", padding: "10px 0" }}>
            <strong style={{ display: "block", fontSize: 13, marginBottom: 4 }}>{group}</strong>
            <code style={{ color: "var(--ink-muted)", fontSize: 12, lineHeight: 1.7 }}>{fields}</code>
          </div>
        ))}
      </div>

      <h3 id="morningstar-fields" className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>
        {isZh ? "字段字典（旧版 v1）" : "Field Dictionary (v1)"}
      </h3>
      <BilingualDataTable
        columns={[["Field", "字段"], ["Meaning", "含义"], ["Boundary", "使用边界"]]}
        rows={[
          ["market_cap", ["Equity market capitalization", "股票总市值"], ["Nullable provider observation", "供应商观测值，可为空"]],
          ["pe_ratio", ["Price-to-earnings ratio", "市盈率"], ["Do not impute missing earnings", "盈利缺失时不得插补"]],
          ["pb_ratio", ["Price-to-book ratio", "市净率"], ["Provider methodology preserved", "保留供应商口径"]],
          ["ps_ratio", ["Price-to-sales ratio", "市销率"], ["Provider methodology preserved", "保留供应商口径"]],
          ["ev_to_ebitda", ["Enterprise value to EBITDA", "企业价值 / EBITDA"], ["May be unavailable for some capital structures", "部分资本结构可能不可用"]],
          ["dividend_yield", ["Dividend yield", "股息率"], ["Currently source-NULL across this archive", "当前归档中源端均为空"]],
          ["earning_yield", ["Earnings yield", "盈利收益率"], ["Nullable; not a trading return", "可为空；并非投资回报率"]],
          ["roe", ["Return on equity", "净资产收益率"], ["Daily snapshot of provider ratio", "供应商比率的日度快照"]],
          ["roa", ["Return on assets", "总资产收益率"], ["Daily snapshot of provider ratio", "供应商比率的日度快照"]],
          ["gross_margin", ["Gross profit margin", "毛利率"], ["Ratio units follow source", "比例单位遵循源端"]],
          ["operating_margin", ["Operating margin", "营业利润率"], ["Ratio units follow source", "比例单位遵循源端"]],
          ["net_margin", ["Net profit margin", "净利率"], ["Ratio units follow source", "比例单位遵循源端"]],
          ["current_ratio", ["Current assets / current liabilities", "流动比率"], ["Nullable for non-comparable issuers", "不可比发行人可能为空"]],
          ["debt_to_equity", ["Debt-to-equity ratio", "债务权益比"], ["Provider methodology preserved", "保留供应商口径"]],
          ["total_revenue", ["Total reported revenue", "营业总收入"], ["Snapshot value, not a filing event timestamp", "快照值，不是披露事件时间"]],
          ["operating_income", ["Operating income", "营业利润"], ["Currency and scale follow source", "币种与量级遵循源端"]],
          ["net_income", ["Net income", "净利润"], ["Currency and scale follow source", "币种与量级遵循源端"]],
          ["ebitda", ["Earnings before interest, taxes, depreciation and amortization", "息税折旧摊销前利润"], ["Provider-computed where available", "按供应商可用口径"]],
          ["operating_cash_flow", ["Cash flow from operations", "经营活动现金流"], ["Snapshot value", "快照值"]],
          ["free_cash_flow", ["Free cash flow", "自由现金流"], ["Provider calculation preserved", "保留供应商计算口径"]],
          ["capital_expenditure", ["Capital expenditure", "资本开支"], ["Sign convention follows source", "正负号遵循源端"]],
          ["total_assets", ["Total assets", "总资产"], ["Snapshot value", "快照值"]],
          ["total_liabilities", ["Total liabilities", "总负债"], ["Snapshot value", "快照值"]],
          ["cash_and_equivalents", ["Cash and cash equivalents", "现金及现金等价物"], ["Snapshot value", "快照值"]],
          ["stockholders_equity", ["Stockholders' equity", "股东权益"], ["Snapshot value", "快照值"]],
          ["adjusted_price", ["Reference adjusted equity price", "辅助复权价格"], ["Not the authoritative market-price API", "不是权威行情接口"]],
          ["dollar_volume", ["Reference dollar volume", "辅助成交额"], ["For context only", "仅作上下文参考"]],
          ["volume", ["Reference share volume", "辅助成交量"], ["For context only", "仅作上下文参考"]],
        ]}
      />
      <p className="callout" style={{ marginBottom: 30 }}>
        {isZh ? (
          <><code>dividend_yield</code> 在旧版归档中源端均为空值；保留该字段以维持结构稳定，请勿视为零。</>
        ) : (
          <><code>dividend_yield</code> is source-null across this legacy archive; it is preserved for schema stability and must not be interpreted as zero.</>
        )}
      </p>

      <section id="morningstar-history" style={{ borderTop: "1px solid var(--rule)", paddingTop: 26, marginBottom: 34 }}>
        <div className="eyebrow" style={{ marginBottom: 8 }}>{isZh ? "历史快照 · v1" : "Daily History · v1"}</div>
        <h3 className="display-title" style={{ fontSize: 30, margin: "0 0 10px" }}>{isZh ? "历史快照（旧版）" : "Daily History (Legacy)"}</h3>
        <EndpointBadge method="GET" path="/v1/fundamentals/morningstar" />
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? "查询去重后的日度宽表。GET 与 POST 接口约束一致。" : "Query deduplicated daily-wide observations. GET query and POST JSON body use the same bounds."}
        </p>
        <ParamTable rows={[
          { name: "symbol / symbols", type: "string", required: false, desc: "Comma-separated US equity tickers; maximum 100.", zh: "逗号分隔的美股代码，最多 100 个。" },
          { name: "start", type: "date", required: false, desc: "Inclusive YYYY-MM-DD start; defaults to end minus 30 calendar days.", zh: "包含式起始日期；默认结束日前 30 天。" },
          { name: "end", type: "date", required: false, desc: "Inclusive YYYY-MM-DD end; defaults to today.", zh: "包含式结束日期；默认今天。" },
          { name: "fields", type: "string", required: false, desc: "Comma-separated subset of the 28 metrics; defaults to all.", zh: "28 个指标的逗号分隔子集；默认全部。" },
          { name: "limit", type: "integer", required: false, desc: "Default 5,000; maximum 10,000.", zh: "默认 5,000，上限 10,000。" },
        ]} />
        <div className="callout" style={{ marginBottom: 18 }}>
          {isZh ? (
            <>未指定 symbol 的横截面查询最多允许 7 个自然日。超过时返回 <code>400 symbol_or_short_window_required</code>。响应中的 <code>truncated=true</code> 表示存在更多记录。</>
          ) : (
            <>Unfiltered cross-sections are limited to seven calendar days. Larger requests return <code>400 symbol_or_short_window_required</code>. <code>truncated=true</code> proves more rows exist.</>
          )}
        </div>
        <pre className="code" style={{ marginBottom: 18 }}>{`curl -sS \
  'https://leandata.uk/v1/fundamentals/morningstar?symbol=AAPL&start=2026-09-15&end=2026-09-17&fields=market_cap,pe_ratio,total_revenue,net_income,free_cash_flow' \
  -H 'Authorization: Bearer YOUR_TOKEN'`}</pre>
        <pre className="code">{`{
  "schema": "morningstar_fundamentals_history_v1",
  "source": "morningstar",
  "scope": "spy_qqq_current_constituent_capture",
  "date_semantics": "Lean Fundamental.Time availability/file date",
  "pit_policy": "not certified strict point-in-time",
  "fill_policy": "source daily fill-forward is preserved; API performs no filling",
  "row_count": 3,
  "truncated": false,
  "rows": [
    {
      "symbol": "AAPL",
      "date": "2026-09-15",
      "market_cap": 4835635601200,
      "pe_ratio": 37.997707,
      "total_revenue": 416161000000,
      "net_income": 112010000000,
      "free_cash_flow": 98767000000
    }
  ]
}`}</pre>
      </section>

      <section id="morningstar-coverage" style={{ borderTop: "1px solid var(--rule)", paddingTop: 26, marginBottom: 32 }}>
        <div className="eyebrow" style={{ marginBottom: 8 }}>{isZh ? "覆盖统计 · v1" : "Coverage · v1"}</div>
        <h3 className="display-title" style={{ fontSize: 30, margin: "0 0 10px" }}>{isZh ? "覆盖与空值审计（旧版）" : "Coverage & NULL Audit (Legacy)"}</h3>
        <EndpointBadge method="GET" path="/v1/fundamentals/morningstar/coverage" />
        <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.65 }}>
          {isZh ? "返回记录总数、日期跨度、股票数及各字段空值统计。" : "Returns physical/logical rows, date range, distinct dates, symbol count, and per-metric NULL counts."}
        </p>
        <pre className="code" style={{ marginBottom: 18 }}>{`curl -sS 'https://leandata.uk/v1/fundamentals/morningstar/coverage' \
  -H 'Authorization: Bearer YOUR_TOKEN'`}</pre>
        <pre className="code">{`{
  "schema": "morningstar_fundamentals_coverage_v1",
  "source": "morningstar",
  "totals": {
    "logical_rows": "847954",
    "physical_rows": "852106",
    "min_date": "2020-01-02",
    "max_date": "2026-09-17",
    "distinct_dates": "1682",
    "symbols": "550"
  },
  "null_counts": { "market_cap": "16441", "pe_ratio": "23764", "dividend_yield": "847954" },
  "years": [ ... ]
}`}</pre>
      </section>

      <h3 className="display-title" style={{ fontSize: 27, margin: "0 0 10px" }}>{isZh ? "权限与响应说明" : "Access & Headers"}</h3>
      <p style={{ color: "var(--ink-muted)", fontSize: 14, lineHeight: 1.7, marginBottom: 14 }}>
        {isZh
          ? "接口需要 Premium 计划 Token。支持并发限制与用量统计，未授权访问返回 403 morningstar_premium_required。"
          : "Both endpoints require a Premium plan token. Requests use historical concurrency, admission pools, and access logging. Unauthorized requests receive 403 morningstar_premium_required."}
      </p>
      <pre className="code">{`X-Cache: HIT
X-Cache-Tier: archive_clickhouse
X-Data-Source: morningstar_fundamentals_archive
X-Request-Id: <uuid>`}</pre>

      <div className="provider-attribution" style={{ marginTop: 24, fontSize: 12, color: "var(--ink-soft)", lineHeight: 1.6 }}>
        {isZh ? (
          <>
            数据源为 Morningstar US Fundamentals。Morningstar 名称及标识归其权利人所有。Leandata 不将本数据集表述为 Morningstar 完整股票池或经认证的严格 PIT 数据。
            <br/><a href="https://www.quantconnect.com/data/morning-star-us-fundamentals" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>官方数据披露 ↗</a>
          </>
        ) : (
          <>
            Morningstar US Fundamentals. Morningstar and its marks are property of their respective owners. Leandata is not presenting this dataset as the complete Morningstar universe or as certified strict point-in-time data.
            <br/><a href="https://www.quantconnect.com/data/morning-star-us-fundamentals" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>Official dataset disclosure ↗</a>
          </>
        )}
      </div>
    </DocContent>
  );
}
function CnSourceChip({ source }) {
  const map = {
    available: { bg: "var(--ok-soft)", fg: "var(--ok)", en: "available · live", zh: "可用·已上线" },
    unavailable: { bg: "var(--danger-soft)", fg: "var(--danger)", en: "reserved · unavailable", zh: "预留·不可用" },
  };
  const m = map[source] || map.available;
  const isZh = useCurrentLanguage() === "zh";
  return (
    <span style={{ padding: "2px 7px", background: m.bg, color: m.fg, fontFamily: "var(--f-mono)", fontSize: 10, textTransform: "uppercase", letterSpacing: ".08em", borderRadius: 3, fontWeight: 600 }}>
      {isZh ? m.zh : m.en}
    </span>
  );
}

function CnLiveBadge() {
  const isZh = useCurrentLanguage() === "zh";
  return (
    <span style={{ padding: "2px 7px", background: "var(--bg-canvas)", border: "1px solid var(--rule-strong)", color: "var(--ink-muted)", fontFamily: "var(--f-mono)", fontSize: 10, textTransform: "uppercase", letterSpacing: ".08em", borderRadius: 3, fontWeight: 600 }}>
      {isZh ? "已上线" : "live"}
    </span>
  );
}

function CnEndpoint({ id, title, method, path, source, params, example, en, zh }) {
  return (
    <div style={{ marginBottom: 36 }}>
      <h3 id={id} className="display-title" style={{ fontSize: 22, margin: "0 0 8px" }}>{title}</h3>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
        <CnLiveBadge />
        <CnSourceChip source={source} />
      </div>
      <EndpointBadge method={method} path={path} />
      <DocDesc en={en} zh={zh} />
      <ParamTable rows={params} />
      <pre className="code" style={{ marginBottom: 8 }}>{example}</pre>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: 0 }}>
        Accounts without CN Data access receive <code>403</code> for <code>/v1/cn/*</code>; access is auto-provisioned by the China plan (¥70/mo).
        <br/>未开通中国数据的账号请求 <code>/v1/cn/*</code> 返回 <code>403</code>；购买 China 套餐（¥70/月）后自动开通，普通套餐不自动包含。
      </p>
    </div>
  );
}

function CnDataSections({ articleId } = {}) {
  const isZh = useCurrentLanguage() === "zh";
  const families = [
    ["cn-daily-bars", "Daily 日线"],
    ["cn-minute-bars", "Minute 分钟线"],
    ["cn-valuation", "Valuation 估值"],
    ["cn-membership", "Membership 成分"],
    ["cn-reference", "Reference 参考"],
    ["cn-fundamentals", "Fundamentals 财报"],
    ["cn-etf", "ETF"],
    ["cn-etf-minute", "ETF 分钟线"],
    ["cn-options", "Options 期权"],
    ["cn-funds", "Funds 基金"],
    ["cn-shareholders", "Shareholders 股东"],
    ["cn-unavailable", "Reserved 预留"],
    ["cn-catalog", "Catalog 目录"],
    ["cn-access", "Access 权限"],
  ];
  return (
    <DocContent articleId={articleId}>
      <div className="eyebrow" style={{ marginBottom: 10, marginTop: 48 }}>CN Data · live</div>
      <h2 id="cn-data-overview" className="display-title" style={{ fontSize: 32, margin: "0 0 8px" }}>{isZh ? "CN Data 中国数据（已上线）" : "CN Data (live)"}</h2>
      <div style={{ border: "1px solid var(--accent-rule)", background: "var(--accent-soft)", borderRadius: 8, padding: "12px 16px", margin: "0 0 20px", fontSize: 13, lineHeight: 1.65 }}>
        <strong style={{ color: "var(--accent-ink)" }}>{isZh ? "已上线 · ¥70/月 · 付款自动开通" : "Live · ¥70/mo · auto-provisioned after payment"}</strong>
        <br/>归档接口以 <code style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>/v1/cn/*</code> 为前缀。China 为独立套餐（¥70/月），在<a href="/research-data">研究数据采购</a>或结账页选择 China 套餐并完成支付后，账号本人自动获得访问权限（own account only）；普通套餐默认不包含。
        <br/><span style={{ color: "var(--ink-muted)" }}>Live archive endpoints under <code style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>/v1/cn/*</code>. China is a standalone plan (¥70/mo): pick it on <a href="/research-data">research-data procurement</a> or checkout and access is auto-provisioned on your own account after payment; not included in ordinary plans.</span>
      </div>
      <DocDesc
        zh="CN Data 提供中国 A 股归档切片：25 个可用数据路由（含 ETF 分钟线 /v1/cn/etf/minute/bars）加目录接口 /v1/cn/catalog。响应携带 coverage=archived_slice：行数为已归档记录数，不是全市场完整覆盖；原始发布时间不代表已验证的时点可用性。日期边界均为包含式；fq 仅支持 archived（原样返回归档价格，不做复权转换），没有 frequency 参数。GET 与 POST 均可调用。"
        en="CN Data serves archived China A-share slices: 25 available data routes (including ETF minute bars at /v1/cn/etf/minute/bars) plus the /v1/cn/catalog directory. Responses carry coverage=archived_slice: row counts describe archived records, not complete market coverage, and raw publication timestamps do not imply validated point-in-time availability. Date bounds are inclusive; fq accepts only archived (prices as stored, no conversion) and there is no frequency parameter. GET and POST are both accepted."
      />
      <div style={{ background: "var(--bg-soft)", border: "1px solid var(--border)", borderRadius: 8, padding: "12px 16px", margin: "0 0 24px", fontSize: 13, lineHeight: 1.65 }}>
        <strong style={{ color: "var(--ink-strong)" }}>请求契约 / Request contract</strong>
        <br/><code>symbols</code>（逗号分隔或 JSON 数组，最多 20 个）· <code>date</code> 或 <code>start</code>/<code>end</code>（包含式）· <code>table</code>（目录中的精确表名，可选，用于筛选表）· <code>limit</code>（1–1000，默认 100）· <code>page_token</code>（翻页至 null 为止）· <code>fq=archived</code>（可省略）。单次调用最多扫描 64 个文件 / 100,000 行；多表路由的每行携带 <code>source_table</code>。未授权账号返回 <code>403</code>。
        <br/><span style={{ color: "var(--ink-soft)" }}>symbols (comma-separated or JSON array, max 20) · date or start/end (inclusive) · table (exact catalog selector) · limit (1–1000, default 100) · page_token (follow until null) · fq=archived (or omit). Each call scans at most 64 files / 100,000 rows; multi-table routes tag rows with source_table. Unauthorized accounts receive 403.</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginBottom: 32 }}>
        {families.map(([anchor, label]) => (
          <a key={anchor} href={"#" + anchor} style={{ textDecoration: "none", border: "1px solid var(--rule)", borderRadius: 8, padding: "10px 12px", fontSize: 13, color: "var(--ink-strong)", background: "var(--bg-paper)" }}>{label} →</a>
        ))}
      </div>

      <CnEndpoint
        id="cn-daily-bars" title={isZh ? "日线 / Daily bars" : "Daily bars"} method="GET/POST" path="/v1/cn/daily/bars" source="available"
        en="Daily OHLCV bars for China A-share symbols, returned as archived. Live companions in the same archive: /v1/cn/options/daily for option daily prices. Dates are inclusive; fq accepts only archived."
        zh="中国 A 股日线 OHLCV，原样返回归档价格。同归档中已上线的配套路由：/v1/cn/options/daily（期权日行情）。日期包含起止当天；fq 仅支持 archived。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated CN symbols (max 20), e.g. 600519.XSHG,000001.XSHE", zh: "逗号分隔的 A 股代码（最多 20 个），例如 600519.XSHG,000001.XSHE" },
          { name: "start", type: "string", required: false, desc: "Inclusive start date YYYY-MM-DD (or use date)", zh: "起始日期（包含），YYYY-MM-DD（或用 date）" },
          { name: "end", type: "string", required: false, desc: "Inclusive end date YYYY-MM-DD", zh: "截止日期（包含），YYYY-MM-DD" },
          { name: "fq", type: "string", required: false, desc: "archived only (or omit); no conversion", zh: "仅支持 archived（可省略），不做复权转换" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/daily/bars \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "600519.XSHG,000001.XSHE", "start": "2024-01-01", "end": "2024-03-31", "fq": "archived"}'`}
      />
      <CnEndpoint
        id="cn-minute-bars" title={isZh ? "分钟线 / Minute bars" : "Minute bars"} method="GET/POST" path="/v1/cn/minute/bars" source="available"
        en="Intraday minute bars for covered A-share symbols. Use date for one session or start/end (inclusive) for a range; fq accepts only archived and there is no frequency parameter."
        zh="覆盖范围内 A 股的分钟线。单日用 date，区间用 start/end（包含起止）；fq 仅支持 archived，无 frequency 参数。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated CN symbols (max 20)", zh: "逗号分隔的 A 股代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "Trading date YYYY-MM-DD (or use start/end)", zh: "交易日期 YYYY-MM-DD（或用 start/end）" },
          { name: "start", type: "string", required: false, desc: "Inclusive start date YYYY-MM-DD", zh: "起始日期（包含）" },
          { name: "end", type: "string", required: false, desc: "Inclusive end date YYYY-MM-DD", zh: "截止日期（包含）" },
          { name: "fq", type: "string", required: false, desc: "archived only (or omit)", zh: "仅支持 archived（可省略）" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/minute/bars \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "600519.XSHG", "date": "2024-03-12"}'`}
      />
      <CnEndpoint
        id="cn-valuation" title={isZh ? "估值 / Valuation" : "Valuation"} method="GET/POST" path="/v1/cn/valuation" source="available"
        en="Per-symbol daily valuation snapshot: P/E (TTM), P/B, P/S, market cap, circulating cap and turnover, as archived."
        zh="逐只证券的每日估值快照：市盈率（TTM）、市净率、市销率、总市值、流通市值与换手率，原样返回归档值。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated CN symbols (max 20)", zh: "逗号分隔的 A 股代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "Trading date YYYY-MM-DD (or use start/end, inclusive)", zh: "交易日期 YYYY-MM-DD（或用 start/end，包含起止）" },
          { name: "fq", type: "string", required: false, desc: "archived only (or omit)", zh: "仅支持 archived（可省略）" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/valuation \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "600519.XSHG", "date": "2024-03-12"}'`}
      />
      <CnEndpoint
        id="cn-membership" title={isZh ? "成分与证券主数据 / Membership" : "Membership & securities"} method="GET/POST" path="/v1/cn/securities" source="available"
        en="Security master: query archived securities by code and date bounds. The /v1/cn/membership/sessions path is reserved and unavailable in this snapshot (see Reserved routes)."
        zh="证券主数据：按代码与日期边界查询已归档证券。/v1/cn/membership/sessions 为预留路径，本快照不可用（见预留路由）。"
        params={[
          { name: "symbols", type: "string", required: false, desc: "Comma-separated CN symbols (max 20)", zh: "逗号分隔的 A 股代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "As-of date YYYY-MM-DD (or use start/end, inclusive)", zh: "截至日期 YYYY-MM-DD（或用 start/end，包含起止）" },
          { name: "start", type: "string", required: false, desc: "Inclusive start date YYYY-MM-DD", zh: "起始日期（包含）" },
          { name: "end", type: "string", required: false, desc: "Inclusive end date YYYY-MM-DD", zh: "截止日期（包含）" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl "https://api.leandata.uk/v1/cn/securities?symbols=600519.XSHG&date=2024-03-12" \
  -H "Authorization: Bearer <TOKEN>"`}
      />
      <CnEndpoint
        id="cn-reference" title={isZh ? "参考数据 / Reference" : "Reference"} method="GET/POST" path="/v1/cn/reference/corporate-actions" source="available"
        en="Corporate actions and market reference: XR/XD schedules, capital changes, name history, listing status, northbound holdings and margin/quota snapshots. Live companions: /v1/cn/reference/northbound, /v1/cn/reference/margin. Multi-table route: pass the exact table selector from /v1/cn/catalog; rows carry source_table."
        zh="公司行为与市场参考：分红送转、股本变动、曾用名、上市状态、北向持仓与融资融券/额度快照。已上线的配套路由：/v1/cn/reference/northbound、/v1/cn/reference/margin。多表路由：table 须传目录中的精确表名；返回行携带 source_table。"
        params={[
          { name: "symbols", type: "string", required: false, desc: "Comma-separated CN symbols (max 20); omit for market-wide", zh: "逗号分隔的 A 股代码（最多 20 个）；省略则返回全市场" },
          { name: "start", type: "string", required: false, desc: "Inclusive start date YYYY-MM-DD", zh: "起始日期（包含）" },
          { name: "end", type: "string", required: false, desc: "Inclusive end date YYYY-MM-DD", zh: "截止日期（包含）" },
          { name: "table", type: "string", required: false, desc: "Exact table selector from the catalog for this route", zh: "本路由目录中的精确表名" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl "https://api.leandata.uk/v1/cn/reference/corporate-actions?symbols=600519.XSHG&start=2024-01-01" \
  -H "Authorization: Bearer <TOKEN>"`}
      />
      <CnEndpoint
        id="cn-fundamentals" title={isZh ? "财务报表 / Fundamentals" : "Fundamentals"} method="GET/POST" path="/v1/cn/fundamentals/statements" source="available"
        en="Quarterly/annual statements, forecasts, performance letters and audit opinions, as archived. Multi-table route: table must be one exact catalog selector (STK_BALANCE_SHEET, STK_BALANCE_SHEET_PARENT, STK_INCOME_STATEMENT, STK_INCOME_STATEMENT_PARENT, STK_CASHFLOW_STATEMENT, STK_CASHFLOW_STATEMENT_PARENT, STK_FIN_FORCAST, STK_PERFORMANCE_LETTERS, STK_REPORT_DISCLOSURE, STK_AUDIT_OPINION); rows carry source_table. No period or frequency parameter."
        zh="季度/年报财务三表、业绩预告、业绩快报与审计意见，原样返回归档值。多表路由：table 须为目录中的精确表名（STK_BALANCE_SHEET、STK_BALANCE_SHEET_PARENT、STK_INCOME_STATEMENT、STK_INCOME_STATEMENT_PARENT、STK_CASHFLOW_STATEMENT、STK_CASHFLOW_STATEMENT_PARENT、STK_FIN_FORCAST、STK_PERFORMANCE_LETTERS、STK_REPORT_DISCLOSURE、STK_AUDIT_OPINION）；返回行携带 source_table。无 period / frequency 参数。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated CN symbols (max 20)", zh: "逗号分隔的 A 股代码（最多 20 个）" },
          { name: "table", type: "string", required: true, desc: "Exact catalog table name (see description)", zh: "目录中的精确表名（见说明）" },
          { name: "date", type: "string", required: false, desc: "Report date YYYY-MM-DD (or use start/end, inclusive)", zh: "报告期日期 YYYY-MM-DD（或用 start/end，包含起止）" },
          { name: "fq", type: "string", required: false, desc: "archived only (or omit)", zh: "仅支持 archived（可省略）" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/fundamentals/statements \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "600519.XSHG", "table": "STK_INCOME_STATEMENT"}'`}
      />
      <CnEndpoint
        id="cn-etf" title={isZh ? "ETF 数据 / ETF" : "ETF"} method="GET/POST" path="/v1/cn/etf/bars" source="available"
        en="ETF daily bars, as archived. Live companions in the same archive: /v1/cn/etf/minute/bars (intraday), /v1/cn/etf/nav (daily NAV) and /v1/cn/etf/shares (daily shares). Dates are inclusive; fq accepts only archived."
        zh="ETF 日线，原样返回归档值。同归档中已上线的配套路由：/v1/cn/etf/minute/bars（分钟线）、/v1/cn/etf/nav（每日净值）、/v1/cn/etf/shares（每日份额）。日期包含起止；fq 仅支持 archived。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated ETF symbols (max 20)", zh: "逗号分隔的 ETF 代码（最多 20 个）" },
          { name: "start", type: "string", required: false, desc: "Inclusive start date YYYY-MM-DD (or use date)", zh: "起始日期（包含）（或用 date）" },
          { name: "end", type: "string", required: false, desc: "Inclusive end date YYYY-MM-DD", zh: "截止日期（包含）" },
          { name: "fq", type: "string", required: false, desc: "archived only (or omit)", zh: "仅支持 archived（可省略）" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/etf/bars \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "510300.XSHG", "start": "2024-01-01", "end": "2024-03-31"}'`}
      />
      <CnEndpoint
        id="cn-etf-minute" title={isZh ? "ETF 分钟线 / ETF minute bars" : "ETF minute bars"} method="GET/POST" path="/v1/cn/etf/minute/bars" source="available"
        en="Intraday ETF minute bars, as archived. Use date for one session or start/end (inclusive) for a range; fq accepts only archived and there is no frequency parameter."
        zh="ETF 分钟线，原样返回归档值。单日用 date，区间用 start/end（包含起止）；fq 仅支持 archived，无 frequency 参数。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated ETF symbols (max 20)", zh: "逗号分隔的 ETF 代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "Trading date YYYY-MM-DD (or use start/end)", zh: "交易日期 YYYY-MM-DD（或用 start/end）" },
          { name: "start", type: "string", required: false, desc: "Inclusive start date YYYY-MM-DD", zh: "起始日期（包含）" },
          { name: "end", type: "string", required: false, desc: "Inclusive end date YYYY-MM-DD", zh: "截止日期（包含）" },
          { name: "fq", type: "string", required: false, desc: "archived only (or omit)", zh: "仅支持 archived（可省略）" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/etf/minute/bars \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "510300.XSHG", "date": "2024-03-12"}'`}
      />
      <CnEndpoint
        id="cn-options" title={isZh ? "期权 / Options" : "Options"} method="GET/POST" path="/v1/cn/options/daily" source="available"
        en="Live option archive routes: /v1/cn/options/daily, /v1/cn/options/contracts, /v1/cn/options/risk-indicators, /v1/cn/options/trade-ranks, /v1/cn/options/preopen, /v1/cn/options/adjustments, /v1/cn/options/exercises. Multi-table routes require the exact table selector from /v1/cn/catalog; rows carry source_table. There is no /v1/cn/options/greeks route."
        zh="已上线的期权归档路由：/v1/cn/options/daily、/v1/cn/options/contracts、/v1/cn/options/risk-indicators、/v1/cn/options/trade-ranks、/v1/cn/options/preopen、/v1/cn/options/adjustments、/v1/cn/options/exercises。多表路由须传目录中的精确表名，返回行携带 source_table。不存在 /v1/cn/options/greeks 路由。"
        params={[
          { name: "symbols", type: "string", required: false, desc: "Comma-separated symbols (max 20)", zh: "逗号分隔的代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "Trading date YYYY-MM-DD (or use start/end, inclusive)", zh: "交易日期 YYYY-MM-DD（或用 start/end，包含起止）" },
          { name: "table", type: "string", required: false, desc: "Exact table selector from the catalog for multi-table routes", zh: "多表路由须传目录中的精确表名" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/options/daily \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "510300.XSHG", "date": "2024-03-12"}'`}
      />
      <CnEndpoint
        id="cn-funds" title={isZh ? "基金 / Funds" : "Funds"} method="GET/POST" path="/v1/cn/funds/nav" source="available"
        en="Live fund archive routes: /v1/cn/funds/nav, /v1/cn/funds/holdings, /v1/cn/funds/dividends, /v1/cn/funds/financial-indicators, /v1/cn/funds/investment-targets. Multi-table routes require the exact table selector from /v1/cn/catalog; rows carry source_table."
        zh="已上线的基金归档路由：/v1/cn/funds/nav、/v1/cn/funds/holdings、/v1/cn/funds/dividends、/v1/cn/funds/financial-indicators、/v1/cn/funds/investment-targets。多表路由须传目录中的精确表名，返回行携带 source_table。"
        params={[
          { name: "symbols", type: "string", required: false, desc: "Comma-separated symbols (max 20)", zh: "逗号分隔的代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "Date YYYY-MM-DD (or use start/end, inclusive)", zh: "日期 YYYY-MM-DD（或用 start/end，包含起止）" },
          { name: "table", type: "string", required: false, desc: "Exact table selector from the catalog for multi-table routes", zh: "多表路由须传目录中的精确表名" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/funds/nav \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "510300.XSHG", "date": "2024-03-12"}'`}
      />
      <CnEndpoint
        id="cn-shareholders" title={isZh ? "股东与基金持仓 / Holders" : "Shareholders & fund holdings"} method="GET/POST" path="/v1/cn/shareholders/top" source="available"
        en="Top holders, float holders, holder counts, pledges and freezes, as archived. Multi-table route: pass the exact table selector from /v1/cn/catalog; rows carry source_table. Live fund companions: /v1/cn/funds/holdings for fund portfolios and /v1/cn/funds/nav for fund net values."
        zh="前十大股东、流通股东、股东户数、质押与冻结，原样返回归档值。多表路由：table 须传目录中的精确表名，返回行携带 source_table。已上线的基金配套路由：/v1/cn/funds/holdings（基金持仓）、/v1/cn/funds/nav（基金净值）。"
        params={[
          { name: "symbols", type: "string", required: true, desc: "Comma-separated CN symbols (max 20)", zh: "逗号分隔的 A 股代码（最多 20 个）" },
          { name: "date", type: "string", required: false, desc: "Report date YYYY-MM-DD (or use start/end, inclusive)", zh: "报告期日期 YYYY-MM-DD（或用 start/end，包含起止）" },
          { name: "table", type: "string", required: false, desc: "Exact table selector from the catalog for this route", zh: "本路由目录中的精确表名" },
          { name: "limit", type: "integer", required: false, desc: "1-1000, default 100; follow page_token until null", zh: "1–1000，默认 100；跟随 page_token 翻页至 null" },
        ]}
        example={`curl -X POST https://api.leandata.uk/v1/cn/shareholders/top \
  -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" \
  -d '{"symbols": "600519.XSHG", "date": "2024-03-31"}'`}
      />
      <div style={{ marginBottom: 36 }}>
        <h3 id="cn-unavailable" className="display-title" style={{ fontSize: 22, margin: "0 0 8px" }}>{isZh ? "预留路由 / Reserved routes" : "Reserved routes"}</h3>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
          <CnLiveBadge />
          <CnSourceChip source="unavailable" />
        </div>
        <DocDesc
          en="/v1/cn/money-flow, /v1/cn/billboard and /v1/cn/membership/sessions are reserved and unavailable in this snapshot: the catalog lists them under unavailable_routes and the service answers 503 route_unavailable. Do not call them; use the 25 available routes plus /v1/cn/catalog."
          zh="/v1/cn/money-flow、/v1/cn/billboard 与 /v1/cn/membership/sessions 为预留路由，本快照不可用：目录将其列于 unavailable_routes，服务端返回 503 route_unavailable。请勿调用；请使用 25 个可用路由加 /v1/cn/catalog。"
        />
        <h3 id="cn-money-flow" className="display-title" style={{ fontSize: 16, margin: "16px 0 4px", color: "var(--ink-muted)" }}><code style={{ fontFamily: "var(--f-mono)", fontSize: 14 }}>/v1/cn/money-flow</code> — {isZh ? "预留·不可用" : "reserved · unavailable"}</h3>
        <h3 id="cn-billboard" className="display-title" style={{ fontSize: 16, margin: "8px 0 4px", color: "var(--ink-muted)" }}><code style={{ fontFamily: "var(--f-mono)", fontSize: 14 }}>/v1/cn/billboard</code> — {isZh ? "预留·不可用" : "reserved · unavailable"}</h3>
        <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: 0 }}>
          Accounts without CN Data access receive <code>403</code> for <code>/v1/cn/*</code>; CN Data requires explicit account authorization.
          <br/>未获得中国数据授权的账号请求 <code>/v1/cn/*</code> 返回 <code>403</code>；需要单独开通账号权限，普通套餐不自动包含。
        </p>
      </div>
      <CnEndpoint
        id="cn-catalog" title={isZh ? "目录 / Catalog" : "Catalog"} method="GET/POST" path="/v1/cn/catalog" source="available"
        en="Snapshot directory: available routes, exact table selectors and archived row counts, plus unavailable_routes. Counts describe archived records, not complete market coverage. No parameters required."
        zh="快照目录：可用路由、精确表名与已归档行数，以及 unavailable_routes。行数为已归档记录数，不是全市场完整覆盖。无需参数。"
        params={[]}
        example={`curl "https://api.leandata.uk/v1/cn/catalog" \
  -H "Authorization: Bearer <TOKEN>"`}
      />

      <h2 id="cn-access" className="display-title" style={{ fontSize: 28, margin: "40px 0 12px" }}>{isZh ? "权限与范围（已上线）" : "Access & scope (live)"}</h2>
      <DocDesc
        zh="已上线：普通套餐默认不包含（含 Premium）。China 独立套餐 ¥70/月，付款成功后自动开通账号本人权限；China 叠加到现有美股套餐，独立到期；两者沿用同一 Token。归档为盘后批量更新，无实时推送。"
        en="Live: not included in ordinary plans (including Premium) by default. The standalone China plan (¥70/mo) auto-provisions access on your own account after payment; China stacks with the US-market subscription, expires independently, and uses the same token. Archive updates are post-close batches; no realtime feed."
      />
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 16 }}>
        <thead><tr><th>Method</th><th>Endpoint</th><th>Family</th><th>Source</th><th>Status</th></tr></thead>
        <tbody>
          {["GET/POST /v1/cn/catalog|catalog|available", "GET/POST /v1/cn/daily/bars|daily|available", "GET/POST /v1/cn/minute/bars|minute|available", "GET/POST /v1/cn/valuation|valuation|available", "GET/POST /v1/cn/securities|membership|available", "GET/POST /v1/cn/reference/corporate-actions|reference|available", "GET/POST /v1/cn/reference/northbound|reference|available", "GET/POST /v1/cn/reference/margin|reference|available", "GET/POST /v1/cn/fundamentals/statements|fundamentals|available", "GET/POST /v1/cn/etf/bars|etf|available", "GET/POST /v1/cn/etf/minute/bars|etf|available", "GET/POST /v1/cn/etf/nav|etf|available", "GET/POST /v1/cn/etf/shares|etf|available", "GET/POST /v1/cn/shareholders/top|shareholders|available", "GET/POST /v1/cn/funds/holdings|funds|available", "GET/POST /v1/cn/funds/nav|funds|available", "GET/POST /v1/cn/funds/dividends|funds|available", "GET/POST /v1/cn/funds/financial-indicators|funds|available", "GET/POST /v1/cn/funds/investment-targets|funds|available", "GET/POST /v1/cn/options/daily|options|available", "GET/POST /v1/cn/options/contracts|options|available", "GET/POST /v1/cn/options/risk-indicators|options|available", "GET/POST /v1/cn/options/trade-ranks|options|available", "GET/POST /v1/cn/options/preopen|options|available", "GET/POST /v1/cn/options/adjustments|options|available", "GET/POST /v1/cn/options/exercises|options|available", "— /v1/cn/money-flow|money-flow|unavailable", "— /v1/cn/billboard|billboard|unavailable", "— /v1/cn/membership/sessions|membership|unavailable"].map((row) => {
            const [route, family, source] = row.split("|");
            const [method, path] = route.split(" ");
            return (
              <tr key={path}>
                <td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>{method}</td>
                <td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>{path}</td>
                <td style={{ fontSize: 12 }}>{family}</td>
                <td style={{ fontSize: 12 }}><CnSourceChip source={source} /></td>
                <td style={{ fontFamily: "var(--f-mono)", fontSize: 11 }}>live</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 12 }}>
        <thead><tr><th>Plan</th><th>CN Data entitlement</th><th>/v1/cn/* access</th></tr></thead>
        <tbody>
          {["Free", "Basic", "Value", "Standard", "Premium"].map((plan) => (
            <tr key={plan}>
              <td style={{ fontSize: 12 }}>{plan}</td>
              <td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>not included</td>
              <td style={{ fontSize: 12 }}>403 without a China plan</td>
            </tr>
          ))}
          <tr>
            <td style={{ fontSize: 12 }}>China (¥70/mo)</td>
            <td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>included · auto-provisioned</td>
            <td style={{ fontSize: 12 }}>200 with valid China-plan token</td>
          </tr>
        </tbody>
      </table>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        CN Data uses your existing unified token. It is not included in ordinary plans; the China plan (¥70/mo) auto-provisions access after payment.
        <br/>中国数据沿用现有 Token；普通套餐默认不包含；China 套餐（¥70/月）付款后自动开通。
      </p>
    </DocContent>
  );
}

const PROXY_FOCUS_BOUNDARIES = [
  ["cn-data-overview", "cn"],
  ["free-plan-usage", "overview"],
  ["post-v1-history-bars", "stocks"],
  ["get-post-v1-indices-history", "indices"],
  ["cash-indices-overview", "indices"],
  ["get-post-v1-indices-minute", "indices"],
  ["spectral-overview", "research"],
  ["get-post-v1-spectral-tick-flow", "research"],
  ["post-v1-history-news", "crypto-news"],
  ["post-v1-stock-history-trade-quote", "stocks"],
  ["market-us-world", "stocks"],
  ["provider-fallback-cache", "options"],
  ["get-post-v1beta3-crypto-us-snapshots", "crypto-news"],
  ["post-v1-crypto-us-latest-orderbooks", "crypto-news"],
  ["error-codes", "overview"],
];

function ProxyApiBody({ focus, articleId }) {
  const lang = useCurrentLanguage();
  const isZh = lang === "zh";
  return (
    <DocContent articleId={articleId} focus={focus} defaultSection="overview" boundaries={PROXY_FOCUS_BOUNDARIES} style={{ maxWidth: 760 }}>

      {/* ── Getting started ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Getting started</div>
      <h2 id="overview" className="display-title" style={{ fontSize: 38, margin: "0 0 8px" }}><Bilingual {...API_CATEGORIES.market} /></h2>
      <DocDesc
        zh="Leandata 提供两类核心服务：Token 门户负责账户注册与 Token 签发管理；行情代理通过稳定公共域名提供历史 REST、实时 REST 与 WebSocket 实时行情流。使用同一 Token 调用套餐已授权且已上线的接口，无需自行配置第三方凭证。"
        en="Leandata provides two core surfaces: a token portal for registration and token issuance, and a high-performance market data proxy for historical REST, realtime REST, and secure WebSocket streaming. Use one unified token for documented available endpoints authorized by your plan, without managing third-party credentials."
      />
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 16 }}>
        <thead><tr><th>Surface</th><th>Public URL</th><th>Auth</th></tr></thead>
        <tbody>
          <tr><td>Token portal</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>{TOKEN_BASE}</td><td style={{ fontSize: 12 }}>username + phone</td></tr>
          <tr><td>REST data proxy</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>{REST_BASE}</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>Bearer &lt;token&gt;</td></tr>
          <tr><td>REST real-time proxy</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>{RT_BASE}</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>Bearer &lt;token&gt;</td></tr>
          <tr><td>WS data proxy</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>{WS_BASE}/stream/*</td><td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>auth message</td></tr>
        </tbody>
      </table>
      <div style={{ background: "var(--bg-soft)", border: "1px solid var(--border)", borderRadius: 8, padding: "12px 16px", margin: "0 0 24px", fontSize: 13 }}>
        <strong style={{ color: "var(--ink-strong)" }}>{"\u26A1"} Stable public endpoints</strong> — use <code>api.leandata.uk</code> for historical REST,
        <code>rt-api.leandata.uk</code> for realtime REST, and <code>wss://leandata.uk/stream/*</code> for streaming.
        All data surfaces accept the same token. Origin hosts and cache tiers may move during failover, so clients should never pin a raw server IP.
        <br/><span style={{ color: "var(--ink-soft)" }}>历史 REST、实时 REST 与 WebSocket 均使用稳定域名和同一 Token。故障切换时源站与缓存层可能调整，客户端不应绑定裸 IP。</span>
      </div>
      <h2 id="authentication" className="display-title" style={{ fontSize: 28, margin: "0 0 12px" }}>{isZh ? "身份鉴权 (Authentication)" : "Authentication"}</h2>
      <DocDesc
        zh="数据接口需要有效的 LeanData Token。将 Token 视为不透明凭据，优先使用 Authorization 请求头，不要放入 URL 或日志："
        en="Data endpoints require an active LeanData token. Treat it as an opaque credential; prefer the Authorization header and never put it in a URL or logs:"
      />
      <pre className="code" style={{ marginBottom: 12 }}>
{`# Option A — Authorization header (preferred)
Authorization: Bearer <TOKEN>

# Option B — token field in request body
{ "token": "<TOKEN>", "symbol": "AAPL", ... }`}
      </pre>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 40px" }}>
        Free access is permanent. Paid US-market and China subscriptions have independent expiry clocks; existing legacy tokens retain their original validity. The proxy returns <code>401</code> for invalid or expired tokens and <code>403</code> if your tier lacks permission for the endpoint.
      </p>

      <p>Repeated invalid credentials may be temporarily throttled. Stop retrying an unchanged invalid or expired token, correct the credential, and honor <code>Retry-After</code> on 429 responses. A queue/capacity 429 is a different condition; use its public error code when diagnosing it.<br/>反复提交无效或过期 Token 可能触发临时限流，应先修正凭据；429 的鉴权保护与数据排队／容量限制是不同原因，请按错误码处理。</p>

      {PublicApiContract()}

      <h2 id="response-delivery" className="display-title" style={{ fontSize: 28 }}>Response delivery / 响应交付与安全调用</h2>
      <p>Ordinary GET and POST queries return their data on the original API request. Clients do not need to discover another service or resend credentials to another host. A successful empty array is a valid empty result for the requested slice, not proof of complete coverage.<br/>普通 GET 和 POST 查询直接在原 API 请求中返回数据。客户端无需探测其他服务或向其他域名重发凭据；成功返回空数组只表示本次切片为空，不代表全量覆盖。</p>
      <p><code>direct=1</code> explicitly permits signed download delivery where available; a cache hit can still return 200. <code>direct=0</code> or <code>no_direct=1</code> keeps delivery on the original request, with <code>no_direct=1</code> taking precedence. Controls do not create different payload cache entries.<br/>只有主动选择 <code>direct=1</code> 才可能收到签名下载跳转；缓存命中仍可直接返回 200。</p>
      <p>The authorized download origin is <code>https://archive-direct.leandata.uk</code>. For optional delivery, POST → 303 is followed with GET and no original body; GET → 307 remains GET. Validate the exact HTTPS origin, preserve the full signed URL, and use a separate request without Authorization, cookies or original credentials. Never log signed URLs; expired links require a new API request. Unexpected POST → 307 should be reported with request time and <code>X-Request-Id</code>.<br/>下载地址已带短时签名，不应转发 Bearer Token。签名地址本身是临时凭据，不要公开或记录到普通日志。</p>
      <p>Normal authorized API archive delivery is included in the endpoint's plan access. The initial API request counts once; the signed download does not add a second public API request. Retrying the API is another request. Separately ordered Bulk Download exports retain their explicit pricing.<br/>正常 API 归档交付沿用套餐权限，不因交付跳转额外收费；初始 API 请求正常计数，签名下载不重复计数。重新发起 API 请求会再次计数；独立批量导出订单单独计价。</p>
      <pre className="code">{`import os
import requests

with requests.Session() as client:
    client.trust_env = False
    response = client.get(
        "https://api.leandata.uk/stable/profile",
        headers={"Authorization": "Bearer " + os.environ["LEANDATA_TOKEN"]},
        params={"symbol": "AAPL", "limit": 1},
        timeout=45,
        allow_redirects=False,
    )
    if response.status_code != 200:
        request_id = response.headers.get("X-Request-Id", "unknown")
        raise RuntimeError(f"HTTP {response.status_code}; request_id={request_id}")
    data = response.json()`}</pre>
      <p>This example requires Premium financial-data access. Public <code>/health</code> reports connectivity only; detailed operational metrics are not a customer API. Log status, public error code, request ID and UTC time when requesting support; omit the token and signed URL.<br/>示例需要 Premium 财务权限。报障提供状态码、错误码、请求 ID 与 UTC 时间即可，无需提供 Token 或签名 URL。</p>

      <h2 id="tiers-permissions" className="display-title" style={{ fontSize: 28, margin: "0 0 16px" }}>{isZh ? "套餐与权限说明 (Tiers & Permissions)" : "Tiers & permissions"}</h2>
      <DocDesc
        zh="Token 套餐决定数据通道和 REST endpoint 权限；运行时安全限制除特别说明外为共享配置。Basic 仅为老账户兼容，不再开放新注册；大批量数据导出请使用独立的 Bulk Download。"
        en="Token plans control access to channels and REST endpoints. Runtime safety limits are shared unless stated otherwise below. Basic is shown only for existing-account compatibility and is closed to new registration; Bulk Download is the separate one-off product above."
      />
      <p>Commercial definitions: <a href="/api/product-catalog"><code>GET /api/product-catalog</code></a>. Catalog version <code>{PRODUCT_CATALOG.version}</code>; prices and capabilities below come from the same public catalog used by checkout. Current request and subscription limits are shown in <a href="/account">account usage</a>.<br/>价格与权限使用公开套餐目录；请求、连接和订阅上限以账户页当前运行时配置为准。</p>
      <table className="tbl card" data-product-catalog={PRODUCT_CATALOG.version} style={{ overflow: "hidden", marginBottom: 12 }}>
        <thead><tr><th>Plan</th><th>Price</th><th>WS channels</th><th>REST access</th><th>Validity</th></tr></thead>
        <tbody>{Object.entries(PRODUCT_CATALOG.tiers).map(([name, tier]) => (
          <tr key={name}>
            <td><span className={`tier ${name}`}>{PRODUCT_CATALOG.plan_details[name]?.name || "Free"}</span></td>
            <td>{name === "free" ? "Free" : `¥${PRODUCT_CATALOG.monthly_prices_cny_minor[name] / 100}/mo`}{PRODUCT_CATALOG.plan_details[name]?.renewal_only ? " · existing accounts" : ""}</td>
            <td>{Object.keys(tier.permissions.ws).filter(key => key !== "test" && tier.permissions.ws[key]).join(", ") || "REST only"}</td>
            <td>{name === "free" ? `Stock/option history: recent ${tier.constraints.history_days} days; contracts/latest snapshots: nearest ${tier.constraints.option_expirations} upcoming expiries` : tier.modes ? Object.entries(tier.modes).map(([mode, permissions]) => <div key={mode}><strong>{mode}:</strong> {Object.keys(permissions.rest).filter(key => permissions.rest[key] && key !== "admin_token_lookup").join(", ")}</div>) : Object.keys(tier.permissions.rest).filter(key => tier.permissions.rest[key] && key !== "admin_token_lookup").join(", ")}{name === "value" && " · REST scope chosen at checkout"}</td>
            <td>{name === "free" ? "Permanent" : name === "china" ? "Independent China expiry" : "Selected market subscription term"}</td>
          </tr>
        ))}</tbody>
      </table>
      <p>Free is permanent. An active US market plan replaces Free capabilities; China adds independently expiring archive access to the same account and token. Expiry of either paid subscription leaves the other subscription and permanent Free baseline intact. Trial is retired for new sales and grants; already granted validity is retained.<br/>Free 长期有效。美股套餐与 China 独立到期，China 叠加后保留美股权限；任一付费订阅到期不影响另一订阅或永久 Free 基线。Trial 已停售且不再新开通，既有有效期保留。</p>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 8px" }}>
        There is currently no tier-specific rolling REST req/min limiter. Upstream provider limits, the shared service ceiling, and overload backpressure still apply.
        <br/>当前没有按套餐执行的 REST 滚动 req/min 限额；服务总并发和过载背压机制仍然生效。
      </p>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        Keep historical REST concurrency within the limit shown in account usage. If a <strong>429</strong> is returned, wait for in-flight requests to complete and retry with exponential backoff.
        <br/>单个账号的历史 REST 并发请遵守账户用量页显示的当前限制。若收到 <strong>429</strong>，请等待在途请求完成并使用指数退避重试。
      </p>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        Basic has access to the full available historical range. There is no Basic-specific date-span, symbol-count, or page-count budget. Requests remain subject to provider limits and shared proxy runtime controls such as historical concurrency, QPS, timeouts, and overload backpressure. Bulk Download is a separate one-off delivery product, not a requirement for older dates.
        <br/>Basic 可以访问全部可用历史数据，不设 Basic 专属的日期跨度、symbol 数或页数预算。请求仍受上游限制和 proxy 运行时控制影响，包括历史并发、QPS、超时和过载背压。Bulk Download 是单独的一次性交付产品，不是解锁旧日期的必要条件。
      </p>

      {(focus === "cn" || articleId?.startsWith("cn-")) && <CnDataSections id="cn-data-overview" articleId={articleId?.startsWith("cn-") ? articleId : undefined} />}

      {/* ── Free Plan Usage & Quickstart ── */}
      <div className="eyebrow" style={{ marginBottom: 10, marginTop: 48 }}>Free Plan Guide</div>
      <h2 id="free-plan-usage" className="display-title" style={{ fontSize: 28, margin: "0 0 16px" }}>Free plan usage &amp; code examples</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 16px" }}>
        The Free plan activates automatically on signup and provides access to market endpoints for evaluation and algorithm prototyping.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Free 计划在注册后自动开通，为策略原型设计与算法回测验证提供市场数据接口访问。</span>
      </p>

      <div style={{ background: "var(--bg-soft)", border: "1px solid var(--border)", borderRadius: 8, padding: "16px", margin: "0 0 24px", fontSize: 13, lineHeight: 1.6 }}>
        <h4 style={{ margin: "0 0 8px", fontSize: 14, color: "var(--ink-strong)" }}>Free Plan Quota &amp; Access Boundaries / 权益与限制边界</h4>
        <ul style={{ margin: "0 0 10px 18px", padding: 0 }}>
          <li><strong>REST Historical Date Window:</strong> Stock queries (IEX) within the most recent <strong>31 calendar days</strong>. Option historical bars &amp; trades within the most recent <strong>{PRODUCT_CATALOG.tiers.free.constraints.history_days} calendar days</strong>. Older dates return <code>403 free_historical_window_exceeded</code>.</li>
          <li><strong>Option Chains &amp; Snapshots:</strong> Access is limited to the <strong>nearest 2 upcoming expiration cycles</strong> (e.g. 0DTE, nearest weekly or monthly expiries). Expiries further out return <code>403 free_option_chain_window_exceeded</code>.</li>
          <li><strong>Real-time WebSocket:</strong> All six channels (stocks, options, boats, overnight, crypto, news). Current admission limits are shown on the account usage page.</li>
          <li><strong>Financial Statements:</strong> Fundamental balance sheet, income, and cash flow archives require an active <strong>Premium</strong> plan (returns <code>403 fmp_premium_required</code>).</li>
        </ul>
        <span style={{ color: "var(--ink-soft)", fontSize: 12 }}>
          中文说明：REST 股票历史数据（IEX）支持最近 31 个日历日内；期权历史分钟 K 线与逐笔成交支持最近 31 个日历日内；期权链与 Greeks 快照支持最近 2 轮到期日；实时 WebSocket 通道全部开放；基本面财务数据需升级至 Premium。
        </span>
      </div>

      <h3 style={{ fontSize: 18, margin: "24px 0 8px" }}>1. Querying historical stock bars (Bounded 31-day range)</h3>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 8px" }}>
        Always provide <code>start</code> and <code>end</code> within the 31-day rolling window:
      </p>
      <pre className="code" style={{ marginBottom: 16 }}>
{`# cURL Example (Recent 5 days of 1-minute bars)
curl -X GET "https://api.leandata.uk/v2/stocks/bars?symbols=SPY&timeframe=1Min&start=2026-08-17&end=2026-08-21" \\
  -H "Authorization: Bearer YOUR_TOKEN"`}
      </pre>

      <h3 style={{ fontSize: 18, margin: "24px 0 8px" }}>2. Option contracts &amp; Greeks snapshots (Nearest 2 expiries)</h3>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 8px" }}>
        Fetch option chain contracts or snapshot Greeks for the nearest 2 expiration cycles:
      </p>
      <pre className="code" style={{ marginBottom: 16 }}>
{`# Fetch contracts for the nearest upcoming expiries
curl -X GET "https://api.leandata.uk/v1/options/contracts?underlying_symbols=SPY" \\
  -H "Authorization: Bearer YOUR_TOKEN"

# Query Greeks and snapshot quotes for a specific near-term expiry
curl -X GET "https://api.leandata.uk/v1/options/snapshots/expiry?underlying=SPY&expiry=2026-08-25" \\
  -H "Authorization: Bearer YOUR_TOKEN"`}
      </pre>

      <h3 style={{ fontSize: 18, margin: "24px 0 8px" }}>3. Real-time WebSocket streaming</h3>
      <pre className="code" style={{ marginBottom: 16 }}>
{`// Connect to wss://leandata.uk/stream
const ws = new WebSocket("wss://leandata.uk/stream");

ws.onopen = () => {
  // Authenticate
  ws.send(JSON.stringify({
    action: "auth",
    key: "YOUR_TOKEN",
    secret: "YOUR_TOKEN"
  }));
};

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (Array.isArray(msg) && msg[0]?.T === "success") {
    // Subscribe to live stock minute bars
    ws.send(JSON.stringify({
      action: "subscribe",
      bars: ["SPY", "AAPL"]
    }));
  }
};`}
      </pre>

      <h3 style={{ fontSize: 18, margin: "24px 0 8px" }}>4. Python SDK quickstart</h3>
      <pre className="code" style={{ marginBottom: 28 }}>
{`import requests
from datetime import datetime, timezone, timedelta

TOKEN = "YOUR_TOKEN"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}

# 1. Fetch recent 1-minute bars (within 31-day window)
end_date = datetime.now(timezone.utc)
start_date = end_date - timedelta(days=5)

resp = requests.get(
    "https://api.leandata.uk/v2/stocks/bars",
    params={
        "symbols": "SPY,QQQ",
        "timeframe": "1Min",
        "start": start_date.strftime("%Y-%m-%d"),
        "end": end_date.strftime("%Y-%m-%d")
    },
    headers=HEADERS
)
print("Bars status:", resp.status_code, resp.json().keys())

# 2. Fetch nearest option contracts
resp_opt = requests.get(
    "https://api.leandata.uk/v1/options/contracts",
    params={"underlying_symbols": "SPY"},
    headers=HEADERS
)
print("Option contracts:", resp_opt.status_code)`}
      </pre>

      <h3 style={{ fontSize: 18, margin: "24px 0 8px" }}>5. Error codes &amp; upgrade paths / 常见拦截错误与升级指引</h3>
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 32 }}>
        <thead>
          <tr><th style={{ width: 220 }}>Error Code</th><th style={{ width: 120 }}>HTTP Status</th><th>Description &amp; Resolution / 说明与解决方式</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><code>free_historical_window_exceeded</code></td>
            <td><code>403 Forbidden</code></td>
            <td>Requested dates exceed the 31-day window. Adjust start/end or upgrade to Standard/Premium at <a href="/account.html" style={{ color: "var(--accent-ink)" }}>account.html</a>.</td>
          </tr>
          <tr>
            <td><code>free_historical_date_range_required</code></td>
            <td><code>403 Forbidden</code></td>
            <td>Missing explicit start/end dates. Free requests require bounded date parameters.</td>
          </tr>
          <tr>
            <td><code>free_option_chain_window_exceeded</code></td>
            <td><code>403 Forbidden</code></td>
            <td>Requested expiration is beyond the nearest 2 upcoming cycles. Upgrade for full multi-year option chains.</td>
          </tr>
          <tr>
            <td><code>fmp_premium_required</code></td>
            <td><code>403 Forbidden</code></td>
            <td>Financial statements (Income, Balance Sheet, Cash Flow) require a Premium subscription.</td>
          </tr>
        </tbody>
      </table>

      {/* ── Token API ── */}
      <div className="eyebrow" style={{ marginBottom: 10, marginTop: 48 }}>Token API</div>

      <h2 id="post-register" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /api/register</h2>
      <p>Create a permanent Free account after email verification. Request a code with <code>POST /api/register/request-code</code>, then submit the returned challenge ID and six-digit code. Upgrade existing accounts through checkout.<br/>邮箱验证后立即开通永久 Free；付费产品从账户页升级。</p>
      <EndpointBadge method="POST" path={`${TOKEN_BASE}/api/register`} />
      <ParamTable rows={[
        { name: "username", type: "string", required: true, desc: "Account username", zh: "账户用户名" },
        { name: "phone", type: "string", required: true, desc: "Account phone number", zh: "账户手机号" },
        { name: "email", type: "string", required: true, desc: "Verified email address", zh: "已验证邮箱" },
        { name: "verification_id", type: "string", required: true, desc: "Challenge ID from request-code", zh: "邮箱验证码请求返回的 challenge_id" },
        { name: "verification_code", type: "string", required: true, desc: "Six-digit email code", zh: "六位邮箱验证码" },
        { name: "tier", type: "string", required: false, desc: "free only (default)", zh: "仅支持 free（默认）" },
      ]} />
      <pre className="code">{`// Request
{ "username": "example-user", "phone": "<PHONE>", "email": "user@example.com", "verification_id": "<CHALLENGE_ID>", "verification_code": "<SIX_DIGIT_CODE>", "tier": "free" }
// Success: approved Free account with token and expiry: null
// Paid tier: 400 registration_is_free_only`}</pre>

      <h2 id="post-check-status" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /api/check-status</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>Poll approval status before attempting token generation.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>在尝试生成 Token 之前，查询账户的审核状态。</span>
      </p>
      <EndpointBadge method="POST" path={`${TOKEN_BASE}/api/check-status`} />
      <ParamTable rows={[
        { name: "username", type: "string", required: true, desc: "The username submitted at registration", zh: "注册时提交的用户名" },
        { name: "phone",    type: "string", required: true, desc: "The phone number submitted at registration", zh: "注册时提交的手机号" },
      ]} />
      <pre className="code" style={{ marginBottom: 28 }}>
{`// Request
{ "username": "example-user", "phone": "<PHONE>" }

// Response — status values: "pending" | "approved" | "rejected" | "not_found"
{ "success": true, "status": "pending", "message": "审核中，请耐心等待。" }`}
      </pre>

      <h2 id="post-generate-token" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /api/generate-token</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Exchange approved credentials for a 30-day UUID token. If a token already exists for this user in the active token list it is returned as-is (not regenerated).
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>凭已审核通过的账号信息换取 30 天有效期的 UUID Token。该用户已签发的 Token 会原样返回，不会重新生成。</span>
      </p>
      <EndpointBadge method="POST" path={`${TOKEN_BASE}/api/generate-token`} />
      <ParamTable rows={[
        { name: "username", type: "string", required: true, desc: "Must match an entry in the approved users database", zh: "必须与已开通数据库中的用户名一致" },
        { name: "phone",    type: "string", required: true, desc: "Must match the phone number on record", zh: "必须与登记在册的手机号一致" },
      ]} />
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Request
{ "username": "ikkipipi", "phone": "15213285787" }

// Response 200
{
  "success": true,
  "token":  "<TOKEN>",
  "expiry": "2026-06-19T14:15:57.059704+00:00",
  "role":   "premium"
}

// Error 401 — credentials not found or not approved
{ "success": false, "message": "User not found or payment pending." }`}
      </pre>

      {/* ── REST History ── */}
      <div className="eyebrow" style={{ marginBottom: 10, marginTop: 0 }}>REST History</div>

      <h2 id="post-v1-history-bars" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/history/bars</h2>
      <DocDesc
        zh="获取美股历史 OHLCV K 线数据（全市场 SIP 官方聚合行情，已复权）。支持自动分页与多级服务端缓存，响应头可通过 X-Cache 查看缓存命中状态。"
        en="Fetch historical OHLCV bars for US equities (SIP consolidated feed, split/dividend adjusted). Paginates automatically up to max_pages. Results are cached server-side; check the X-Cache response header for HIT / MISS."
      />
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/history/bars`} />
      <ParamTable rows={[
        { name: "symbol",    type: "string",  required: true,  desc: "Ticker (e.g. AAPL). Comma-separated for multi-symbol.", zh: "美股股票代码（如 AAPL），支持逗号分隔多标的" },
        { name: "start",     type: "string",  required: true,  desc: "ISO 8601 date or datetime (e.g. 2024-01-02)", zh: "起始日期或时间戳（包含），推荐 ISO 8601 格式" },
        { name: "end",       type: "string",  required: true,  desc: "ISO 8601 date or datetime", zh: "截止日期或时间戳（不含），推荐 ISO 8601 格式" },
        { name: "timeframe", type: "string",  required: false, desc: "1Min | 5Min | 15Min | 30Min | 1Hour | 1Day (default: 1Min)", zh: "K 线周期（默认 1Min，支持 5Min/15Min/1Hour/1Day）" },
        { name: "feed",      type: "string",  required: false, desc: "sip | iex (default: sip)", zh: "数据源通道（默认 sip 官方全市场聚合行情）" },
        { name: "limit",     type: "integer", required: false, desc: "Bars per page, 1–10000 (default: 10000)", zh: "单页最大返回 K 线路数（1-10000，默认 10000）" },
        { name: "max_pages", type: "integer", required: false, desc: "Max pagination pages (default: 100)", zh: "自动分页拉取的最大页数上限（默认 100）" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/history/bars \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbol":"AAPL","timeframe":"1Day","start":"2024-01-02","end":"2024-01-05","limit":5}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response  (X-Cache: MISS on first call, HIT on repeat)
{
  "bars": {
    "AAPL": [
      { "o": 185.06, "h": 186.33, "l": 181.83, "c": 183.56,
        "v": 82496943, "vw": 183.77, "n": 1009074,
        "t": "2024-01-02T05:00:00Z" },
      { "o": 182.16, "h": 183.80, "l": 181.38, "c": 182.19,
        "v": 58418916, "vw": 182.26, "n": 656956,
        "t": "2024-01-03T05:00:00Z" }
    ]
  },
  "pages": 1
}`}
      </pre>

      <h2 id="get-post-v1-indices-history" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/indices/history</h2>
      <DocDesc
        zh="获取 CBOE 官方现金指数日线数据。支持标普500指数 (SPX)、恐慌指数 (VIX) 和 3个月波动率指数 (VIX3M)。这是现金指数本身的历史价格，非期权链或期货；CBOE 官方发布的 SPX 数据仅含收盘价。"
        en="Fetch normalized daily cash-index history from CBOE. Supported symbols are SPX, VIX, and VIX3M. This is index-level data, not option-chain contracts or VIX futures. CBOE publishes SPX as close-only, so its open, high, and low fields are null."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/indices/history`} />
      <ParamTable rows={[
        { name: "symbol", type: "string", required: true, desc: "SPX | VIX | VIX3M", zh: "指数代码：SPX（标普500）、VIX（恐慌指数）、VIX3M" },
        { name: "start",  type: "string", required: true, desc: "Inclusive start date in YYYY-MM-DD format", zh: "起始日期（包含），YYYY-MM-DD 格式" },
        { name: "end",    type: "string", required: true, desc: "Inclusive end date in YYYY-MM-DD format", zh: "截止日期（包含），YYYY-MM-DD 格式" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/indices/history?symbol=VIX&start=2024-01-02&end=2024-01-05"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "schema": "index_history_v1",
  "symbol": "VIX",
  "start": "2024-01-02",
  "end": "2024-01-05",
  "timeframe": "1Day",
  "provider": "cboe",
  "cash_index": true,
  "count": 4,
  "data": [
    { "date": "2024-01-02", "open": 13.22, "high": 14.23, "low": 13.10, "close": 13.20 }
  ],
  "request_id": "..."
}`}
      </pre>

      <h2 id="cash-indices-overview" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>QuantConnect 现金指数分钟线 / Cash-indices minute archive</h2>
      <DocDesc
        zh="十二个现金指数的 1 分钟 OHLC 归档，源端无 volume 列。起 2020-01-02，时间戳统一为 UTC。下面四个接口均为 Paid plan，Free 返回 403 cash_indices_paid_plan_required。"
        en="1-minute OHLC archive for twelve cash indices since 2020-01-02 (no volume column exists at the source). Timestamps are UTC. All four endpoints below require a paid plan; Free returns 403 cash_indices_paid_plan_required."
      />
      <ul style={{ fontSize: 14, lineHeight: 1.8, color: "var(--ink-muted)", margin: "0 0 16px", paddingLeft: 20 }}>
        <li><strong style={{ color: "var(--ink-strong)" }}>覆盖 12 个标的 / 12 symbols</strong>：SPX、NDX、VIX、DJI、VIX3M、VIX6M、RUT、DXY、TNX、VVIX、SKEW、VXN。<br/><span>SPX, NDX, VIX, DJI, VIX3M, VIX6M, RUT, DXY, TNX, VVIX, SKEW and VXN.</span></li>
        <li><strong style={{ color: "var(--ink-strong)" }}>会话映射 / Session mapping</strong>：SPX/VIX/DJI/VIX3M/VIX6M/RUT/TNX/VVIX/SKEW/VXN 按 America/Chicago，NDX/DXY 按 America/New_York；DXY 近 24 小时交易，每日 17:00–18:00 ET 休市，节假日全天休市。<br/><span>SPX/VIX/DJI/VIX3M/VIX6M/RUT/TNX/VVIX/SKEW/VXN follow America/Chicago, NDX/DXY follow America/New_York; DXY trades near-24h with a daily 17:00–18:00 ET break and is closed on holidays.</span></li>
        <li><strong style={{ color: "var(--ink-strong)" }}>缺失处理 / Gaps</strong>：提前收市与稀疏日 bar 较少，缺失 bar 原样保留、不填补。<br/><span>Early-close and sparse days carry fewer bars; missing bars are preserved, never filled.</span></li>
        <li><strong style={{ color: "var(--ink-strong)" }}>日度派生 / Derived daily</strong>：仅 SPX/NDX/VIX/DJI（交易所时区切分，open 取首 bar、close 取尾 bar）；其余八个标的为分钟线专用，日度请客户端自行 resample，请求它们返回 400 invalid_symbol。<br/><span>Only SPX/NDX/VIX/DJI (bucketed in listing-exchange time; open is the first bar, close the last). The other eight symbols are minute-only: resample client-side, requesting them returns 400 invalid_symbol.</span></li>
      </ul>
      <ProviderStats items={[
        ["9,741,555", "minute bars (UTC, as of 2026-09-20)", "分钟 bar（UTC，截至 2026-09-20）"],
        ["6,748", "derived daily bars (4 symbols, as of 2026-09-20)", "派生日线（4 标的，截至 2026-09-20）"],
        ["2,420", "distinct UTC dates (DXY near-24h)", "不同 UTC 日期（含 DXY 近 24 小时）"],
        ["2020 → 2026", "archive window", "归档区间"],
      ]} />
      <h3 style={{ fontSize: 17, margin: "0 0 8px", color: "var(--ink-strong)" }}>快速示例 / Quickstart</h3>
      <pre className="code" style={{ marginBottom: 12 }}>
{`import requests

TOKEN = "<TOKEN>"  # Paid plan required; Free returns 403
resp = requests.get(
    "https://api.leandata.uk/v1/indices/daily",
    params={"symbols": "SPX,NDX", "start": "2026-09-15", "end": "2026-09-17"},
    headers={"Authorization": f"Bearer {TOKEN}"},
    timeout=30,
)
resp.raise_for_status()
for row in resp.json()["rows"]:
    print(row["symbol"], row["date"], row["close"], f'({row["bars"]} bars)')`}      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`# Expected shape (one row per symbol-date)
{ "symbol": "VIX", "date": "2026-09-15", "open": 16.84, "high": 17.84,
  "low": 16.84, "close": 17.21, "bars": 405 }  # bars = minute bars behind the day`}      </pre>

      <h2 id="get-post-v1-indices-minute" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/indices/minute</h2>
      <DocDesc
        zh="查询现金指数分钟线。symbol 支持全部十二个标的（SPX、NDX、VIX、DJI、VIX3M、VIX6M、RUT、DXY、TNX、VVIX、SKEW、VXN，最多 12 个）；start/end 为 UTC 日历日（包含）；默认 limit 5,000，最大 10,000，超量返回 truncated=true。无 symbol 的横截面请求最多 7 个包含首尾的日历日。Paid plan 可用，Free 返回 403。"
        en="Query cash-index minute bars. All twelve symbols are supported (SPX, NDX, VIX, DJI, VIX3M, VIX6M, RUT, DXY, TNX, VVIX, SKEW, VXN; max 12); start/end are inclusive UTC calendar days; default limit 5,000, max 10,000 with truncated=true on overflow. Unfiltered cross-sections are limited to 7 inclusive calendar days. Paid plans only; Free returns 403."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/indices/minute`} />
      <ParamTable rows={[
        { name: "symbol / symbols", type: "string", required: false, desc: "12 cash-index symbols; comma-separated, max 12", zh: "十二个现金指数代码，逗号分隔，最多 12 个" },
        { name: "start", type: "date", required: false, desc: "Inclusive UTC date YYYY-MM-DD; defaults to end minus 30 days", zh: "起始 UTC 日期（包含）；默认 end 前 30 天" },
        { name: "end", type: "date", required: false, desc: "Inclusive UTC date YYYY-MM-DD; defaults to today", zh: "结束 UTC 日期（包含）；默认今天" },
        { name: "limit", type: "integer", required: false, desc: "Default 5,000; maximum 10,000", zh: "默认 5,000，最大 10,000" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/indices/minute?symbol=SPX&start=2026-09-15&end=2026-09-17&limit=3"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response excerpt
{
  "schema": "cash_indices_minute_history_v1",
  "scope": "qc_cash_indices",
  "ts_semantics": "UTC timestamps normalized from exchange-local sessions",
  "row_count": 3,
  "truncated": false,
  "rows": [
    { "symbol": "SPX", "ts": "2026-09-15 13:31:00", "open": 7612.82, "high": 7617.26, "low": 7609.95, "close": 7614.18 }
  ]
}`}
      </pre>

      <h2 id="get-v1-indices-minute-coverage" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET /v1/indices/minute/coverage</h2>
      <DocDesc
        zh="返回分钟线总量、起止 UTC 时间戳、distinct 日期数和分 symbol 覆盖。Paid plan 可用，Free 返回 403。"
        en="Return minute-bar totals, UTC bounds, distinct dates and per-symbol coverage. Paid plans only; Free returns 403."
      />
      <EndpointBadge method="GET" path={`${REST_BASE}/v1/indices/minute/coverage`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/indices/minute/coverage"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response excerpt (verified 2026-09-20)
{
  "schema": "cash_indices_minute_coverage_v1",
  "totals": { "rows": "9741555", "distinct_dates": "2420", "symbols": "12",
    "min_ts": "2020-01-02 05:01:00", "max_ts": "2026-09-19 04:00:00" },
  "by_symbol": [ ... ]
}`}
      </pre>

      <h2 id="get-post-v1-indices-daily" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/indices/daily</h2>
      <DocDesc
        zh="查询由分钟线派生的现金指数日线：仅支持 SPX/NDX/VIX/DJI 四个标的；date 按上市交易所时区切分，open/high/low/close 为首/最高/最低/尾 bar，附 bars 与 session 起止（UTC）。其余八个分钟线专用标的请客户端自行 resample，请求它们会返回 400 invalid_symbol。Paid plan 可用，Free 返回 403。"
        en="Query daily bars derived from the minute archive: only SPX/NDX/VIX/DJI are supported; date is bucketed in listing-exchange time, open/high/low/close come from the first/highest/lowest/last bars, plus bar counts and UTC session bounds. The other eight minute-only symbols must be resampled client-side; requesting them returns 400 invalid_symbol. Paid plans only; Free returns 403."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/indices/daily`} />
      <ParamTable rows={[
        { name: "symbol / symbols", type: "string", required: false, desc: "SPX, NDX, VIX, DJI; comma-separated, max 4", zh: "仅 SPX、NDX、VIX、DJI，逗号分隔，最多 4 个" },
        { name: "start", type: "date", required: false, desc: "Inclusive YYYY-MM-DD; defaults to end minus 30 days", zh: "起始日期（包含）；默认 end 前 30 天" },
        { name: "end", type: "date", required: false, desc: "Inclusive YYYY-MM-DD; defaults to today", zh: "结束日期（包含）；默认今天" },
        { name: "limit", type: "integer", required: false, desc: "Default 5,000; maximum 10,000", zh: "默认 5,000，最大 10,000" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/indices/daily?symbol=VIX&start=2026-09-15&end=2026-09-17"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response excerpt
{
  "schema": "cash_indices_daily_history_v1",
  "rows": [
    { "symbol": "VIX", "date": "2026-09-15", "open": 16.84, "high": 17.84, "low": 16.84, "close": 17.21, "bars": 405 }
  ]
}`}
      </pre>

      <h2 id="get-v1-indices-daily-coverage" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET /v1/indices/daily/coverage</h2>
      <DocDesc
        zh="返回日线总量、日期范围和分 symbol 覆盖（含平均 bar 数）。Paid plan 可用，Free 返回 403。"
        en="Return daily-bar totals, date range and per-symbol coverage including average bars. Paid plans only; Free returns 403."
      />
      <EndpointBadge method="GET" path={`${REST_BASE}/v1/indices/daily/coverage`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/indices/daily/coverage"`}
      </pre>
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Response excerpt (verified 2026-09-20)
{
  "schema": "cash_indices_daily_coverage_v1",
  "totals": { "rows": "6748", "min_date": "2020-01-02", "max_date": "2026-09-18", "symbols": "4" },
  "by_symbol": [ ... ]
}`}
      </pre>

      {/* ── Research Signals ── */}
      <ProviderHero
        id="brain-overview"
        provider="brain"
        eyebrow="Research Data · Included with paid plans"
        title="Brain Stock Ranking"
        zhTitle="Brain 股票排名"
        en="Brain produces daily stock scores for several forecast horizons and updates its stock universe annually. LeanData's planned Research Data API provides original scores for the 2, 3, 5, 10 and 21 day horizons and the securities with recorded scores."
        zh="Brain 按日生成多个预测周期的股票评分，并逐年调整股票池。LeanData 拟在 Research Data 中提供 2、3、5、10、21 日五个周期的原始评分，以及有评分记录的历史证券名单。"
        chips={["2 · 3 · 5 · 10 · 21 days", "daily scores", "dated universe"]}
        logo="/docs/illustrations/brain-ranking-horizontal-v2.png"
        alt="Brain Stock Ranking editorial title graphic"
      />
      <BrainStatus snapshot />
      <DocDesc
        en="The archive inspected on 17 October 2026 contains 4,243,741 rows and 2220 distinct securities from 1 January 2010 through 16 October 2026. The latest observed date contains 947 securities. The 2220 count is the historical union, not the size of today's stock universe."
        zh="2026 年 10 月 17 日核查的归档包含 4,243,741 行、2220 个不同证券身份，日期为 2010-01-01 至 2026-10-16；最新观测日有 947 个证券身份。2220 是历史证券并集，不是当前股票池规模。"
      />
      <ParamTable rows={[
        { name: "date", type: "date", desc: "Source observation date; not a precise publication timestamp", zh: "源记录的观测日期，不代表精确发布时间" },
        { name: "security_id", type: "string", desc: "Stable LeanData security ID for historical queries", zh: "用于历史查询的稳定证券身份" },
        { name: "symbol", type: "string", desc: "Ticker label recorded with the score", zh: "随评分记录的股票代码标签" },
        { name: "rank2days", type: "number", desc: "Original 2-day score at five decimal places", zh: "保留五位小数的原始 2 日评分" },
        { name: "rank3days", type: "number", desc: "Original 3-day score at five decimal places", zh: "保留五位小数的原始 3 日评分" },
        { name: "rank5days", type: "number", desc: "Original 5-day score at five decimal places", zh: "保留五位小数的原始 5 日评分" },
        { name: "rank10days", type: "number", desc: "Original 10-day score at five decimal places", zh: "保留五位小数的原始 10 日评分" },
        { name: "rank21days", type: "number", desc: "Original 21-day score at five decimal places", zh: "保留五位小数的原始 21 日评分" },
      ]} />
      <DocDesc
        en="Scores are not ordinal positions or realized returns. They are returned without filling missing dates or reranking a requested subset. A missing row does not prove that a security was outside Brain's official universe. Use security_id for long histories: a ticker can refer to different securities over time. Fitted predictions and price/fundamental fitting panels are not included."
        zh="评分不是名次或已实现收益；不补齐缺失日期，也不在请求子集内重新排序。缺少记录不能证明该证券不属于 Brain 官方股票池。长期历史查询请使用 security_id：同一个 ticker 在不同时期可能对应不同证券。本产品不包含拟合预测或价量、基本面拟合面板。"
      />

      <h2 id="brain-universe-snapshot" className="display-title">GET / POST /v1/signals/brain-stock-ranking/universe/snapshot</h2>
      <BrainStatus snapshot />
      <DocDesc
        en="Get the complete recorded stock universe for one date. Use date=latest for the newest recorded date, or specify YYYY-MM-DD. GET and POST return the same result."
        zh="读取某一天已收录的完整股票池。date=latest 返回最新记录日，也可指定 YYYY-MM-DD。GET 与 POST 结果相同。"
      />
      <EndpointBadge method="GET / POST" path={`${REST_BASE}/v1/signals/brain-stock-ranking/universe/snapshot`} />
      <ParamTable rows={[
        { name: "date", type: "string", required: true, desc: "Exact YYYY-MM-DD, or latest; no default", zh: "指定日期 YYYY-MM-DD，或 latest；必须填写" },
      ]} />
      <pre className="code">{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/signals/brain-stock-ranking/universe/snapshot?date=latest"`}</pre>
      <pre className="code">{`curl -X POST -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"date":"2026-10-16"}' \\
  "${REST_BASE}/v1/signals/brain-stock-ranking/universe/snapshot"`}</pre>
      <pre className="code">{`// Response shape; illustrative single-member snapshot
{
  "date": "2026-10-16",
  "count": 1,
  "data": [
    {"security_id": "5a47ccfa-51af-5d53-aa89-c8a496623673", "symbol": "A"}
  ]
}`}</pre>
      <DocDesc
        en="date is the resolved observation date. count is the number of members, and data contains the full snapshot without pagination (maximum 10000 members). The archive inspected on 17 October 2026 has 947 members on 16 October. No scores or ingestion metadata are returned."
        zh="date 为实际读取的记录日期，count 为证券数量，data 一次返回全部名单，不分页，最多 10000 个证券。2026-10-17 核查时，10 月 16 日实际有 947 个证券。此接口不返回评分或导入元数据。"
      />
      <DocDesc
        en="An exact date with no snapshot returns 404 brain_snapshot_not_found, including weekends or gaps without records. It never substitutes a previous date. This is the set of securities with recorded scores, not Brain's official constituent list. Dates are observation labels; historical publication-time versions are not available."
        zh="指定日期没有记录时返回 404 brain_snapshot_not_found，周末或缺失日也不会自动改取前一天。这是当天有评分记录的证券集合，不是 Brain 官方成分名单。日期仅为观测标签，暂不提供当时已发布版本的历史回溯。"
      />
      <DocDesc
        en="A missing or invalid Token returns 401; an account without an active paid subscription returns 403. Missing date, unsupported filters, score fields, limits or as_of return 400. Default delivery returns JSON on the same origin. direct=1 opts into signed delivery under the shared GET 307 / POST 303 contract."
        zh="未提供或无效 Token 返回 401；无有效付费套餐的账号返回 403。缺少 date，或传入筛选、评分字段、limit、as_of 等不支持的参数返回 400。默认同域返回 JSON；direct=1 使用统一的 GET 307 / POST 303 签名下载方式。"
      />

      <h2 id="brain-history" className="display-title">GET / POST /v1/signals/brain-stock-ranking</h2>
      <BrainStatus />
      <DocDesc en="Read original scores over an inclusive date range. GET query parameters and POST JSON bodies use the same fields." zh="按包含首尾日期的区间读取原始评分。GET 查询参数与 POST JSON 请求体使用相同字段。" />
      <ParamTable rows={[
        { name: "start / end", type: "date", required: true, desc: "Inclusive YYYY-MM-DD dates", zh: "起止日期，YYYY-MM-DD，包含首尾" },
        { name: "security_ids / symbols", type: "string", desc: "Choose one filter, up to 100 comma-separated values; ambiguous tickers must be replaced with a security ID", zh: "二选一，最多 100 个逗号分隔值；ticker 有歧义时须改用 security_id" },
        { name: "fields", type: "string", desc: "Optional comma-separated score fields; default all five horizons", zh: "可选，逗号分隔的评分字段；默认返回五个周期" },
        { name: "limit", type: "integer", desc: "Default 1000; maximum 10000", zh: "默认 1000，最大 10000" },
        { name: "release", type: "string", desc: "Published data version returned by the first page", zh: "首页返回的已发布数据版本" },
        { name: "cursor", type: "string", desc: "Use next_cursor with the same release and filters", zh: "续页使用 next_cursor，数据版本和筛选条件须保持一致" },
      ]} />
      <DocDesc en="Filtered requests cover at most 366 calendar days; unfiltered cross-sections cover at most seven calendar days. Split longer histories into smaller ranges. Each page is ordered by date and security_id." zh="带证券筛选的单次请求最多覆盖 366 个日历日；不筛选证券的截面请求最多覆盖 7 个日历日。更长历史请分段读取。每页按日期和 security_id 排序。" />
      <pre className="code">{`// Planned response example — API not yet available
{
  "dataset": "brain-stock-ranking",
  "release": "brain-20261017-r1",
  "count": 1,
  "data": [
    {"date": "2026-10-15", "security_id": "5a47ccfa-51af-5d53-aa89-c8a496623673", "symbol": "A", "rank2days": -0.00104, "rank3days": -0.00128, "rank5days": -0.00704, "rank10days": 0.00719, "rank21days": 0.02256}
  ],
  "truncated": false,
  "next_cursor": null
}`}</pre>
      <DocDesc en="The release above is illustrative. count is the number of rows on this page. A null next_cursor only means pagination ended. No matching records returns an empty data array; missing scores are not zero." zh="上例 release 仅为示意。count 是本页行数；next_cursor 为空只表示分页结束。没有匹配记录时 data 为空，缺失评分不等于零。" />

      <h2 id="brain-latest" className="display-title">GET / POST /v1/signals/brain-stock-ranking/latest</h2>
      <BrainStatus />
      <DocDesc en="Read the cross-section on the latest observation date in the published release. resolved_date identifies that date for all returned securities." zh="读取已发布数据版本中最新观测日的完整截面。resolved_date 明确标识所有返回证券共同使用的日期。" />
      <ParamTable rows={[
        { name: "security_ids / symbols", type: "string", desc: "Optional; choose one filter with at most 100 identities", zh: "可选，二选一，最多 100 个证券身份" },
        { name: "fields", type: "string", desc: "Optional subset of the five score fields; default all five", zh: "可选五个评分字段中的子集；默认全部返回" },
        { name: "limit / release / cursor", type: "pagination", desc: "Same pagination rules as history", zh: "与历史接口相同的分页规则" },
      ]} />
      <DocDesc en="A security without a score on resolved_date is omitted. Its older score is not carried forward. Use the history endpoint to inspect earlier observations. start and end are not accepted here. Latest means latest published data, not a live or intraday forecast." zh="某证券在 resolved_date 没有评分时不返回该行，也不拿旧评分补齐。较早记录请查历史接口。本接口不接受 start、end。latest 指最新已发布数据，不表示实时或盘中预测。" />

      <h2 id="brain-securities" className="display-title">GET / POST /v1/signals/brain-stock-ranking/securities</h2>
      <BrainStatus />
      <DocDesc en="Find securities with recorded scores on a date or during a period. This is observed data coverage, not Brain's official constituent list." zh="查询某日或某段时期有评分记录的证券。这是已观测数据的覆盖名单，不是 Brain 官方完整成分表。" />
      <ParamTable rows={[
        { name: "date", type: "date", desc: "One exact observation date; choose this or start/end", zh: "精确观测日期，与 start/end 二选一" },
        { name: "start / end", type: "date", desc: "Inclusive period of at most one calendar year", zh: "包含首尾的日期区间，最多一个日历年" },
        { name: "limit / release / cursor", type: "pagination", desc: "Default limit 1000, maximum 10000; continue within the same release", zh: "limit 默认 1000、最大 10000；同一数据版本内续页" },
      ]} />
      <DocDesc en="Rows contain security_id, symbol, first_observed_date, last_observed_date and observations within the requested period, sorted by security_id. First and last dates do not establish continuous membership between them. To obtain the full historical union, merge yearly results by security_id." zh="每行包含 security_id、symbol，以及请求区间内的 first_observed_date、last_observed_date、observations，按 security_id 排序。首次与末次出现日期不代表期间连续在池。全历史名单可按年查询后按 security_id 合并。" />

      <h2 id="brain-coverage" className="display-title">GET / POST /v1/signals/brain-stock-ranking/coverage</h2>
      <BrainStatus />
      <DocDesc en="Check the published date range, observed row count, historical security count and latest-date security count. historical_security_count and latest_date_security_count describe different populations. Coverage also identifies available score fields and per-field value counts." zh="查看已发布日期范围、观测行数、历史证券并集数和最新观测日证券数。historical_security_count 与 latest_date_security_count 的统计范围不同。覆盖信息同时列出可用评分字段及各字段的观测值数量。" />
      <ParamTable rows={[
        { name: "start / end, security_ids / symbols", type: "filters", desc: "Optional; use the same date and identity bounds as history. Responses identify the applied filters", zh: "可选，沿用历史接口的日期和证券限制；响应明确列出已应用的筛选条件" },
        { name: "by", type: "string", desc: "Optional date or year breakdown with pagination", zh: "可选 date 或 year，分页返回按日或按年统计" },
        { name: "limit / release / cursor", type: "pagination", desc: "Use for breakdown pages; keep the same release and filters", zh: "用于分组统计续页；保持相同数据版本和筛选条件" },
      ]} />
      <DocDesc en="Without filters, coverage describes the whole published release. With filters, it describes matching records only. New daily data becomes visible after publication completes. The update time has not been announced. Historical dates do not establish when a score became available intraday." zh="不加筛选时统计整个已发布数据版本；加筛选时只统计匹配记录。每日新数据将在发布完成后统一可见，目前尚未公布更新时间。历史日期不能证明评分在当日某个时刻已可获取。" />

      <ProviderHero
        id="spectral-overview"
        provider="quantconnect"
        eyebrow="QuantConnect research signal · Currently free"
        title="Spectral Tick-Flow Signal"
        zhTitle="Spectral Tick-Flow 频谱订单流信号"
        en="A daily research signal designed to detect persistent periodic structure in equity trading flow. The API covers a historical-SPY-membership dataset and returns a revision-aware, deduplicated latest view through bounded, authenticated queries."
        zh="用于识别股票成交订单流中持续周期结构的日频研究信号。API 面向历史 SPY 成分范围，通过有界、认证查询返回修订感知且去重后的 latest view。"
        chips={["daily signal", "historical SPY membership", "stable Equity SID", "10 source fields", "free with token"]}
        logo={null}
      />

      <ProviderStats items={[
        ["1,436,047", "logical signal rows", "逻辑信号行"],
        ["898", "underlying Equity SIDs", "底层 Equity SID"],
        ["2,839", "distinct signal dates", "不同信号日期"],
        ["2009 → 2026", "observed archive window", "已观测归档区间"],
      ]} />

      <h3 id="spectral-methodology" className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>信号解读 / Interpreting the signal</h3>
      <ProviderFeatures items={[
        ["Periodic execution", "Execution fields describe periodic structure detected in trade flow; they are research features, not orders or guaranteed forecasts.", "Execution 字段描述成交订单流中的周期结构；它们是研究特征，不是订单或收益保证。"],
        ["Volume spectrum", "Volume fields summarize dominant periodicity and the share of observed volume variation explained by that component.", "Volume 字段概括主导周期及该周期对观测成交量变化的解释比例。"],
        ["Cross-sectional ranking", "ExecutionScore can support daily ranking, confirmation, or position-sizing research across a universe.", "ExecutionScore 可用于股票池日度排序、信号确认或仓位研究。"],
        ["Sparse by design", "Missing dates and NULL fields remain missing. Leandata performs no interpolation, forward fill, or zero substitution.", "缺失日期和 NULL 原样保留；Leandata 不插值、不前填、也不替换为零。"],
      ]} />

      <h3 id="spectral-processing" className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>去重与版本处理 / Deduplication and version handling</h3>
      <ProviderFlow items={[
        ["Stable key", "Group observations by underlying SID + signal date", "按底层 SID + 信号日期分组"],
        ["Resolve version", "Find the newest admitted version for each logical key", "为每个逻辑键确定最新纳入版本"],
        ["Preserve distinct rows", "Keep every different row in that newest version", "保留最新版本中的每条不同记录"],
        ["Expose provenance", "Return source_file, captured_at, and row_hash", "返回 source_file、captured_at 与 row_hash"],
      ]} />

      <div className="provider-note">
        <strong>历史身份与覆盖边界 / Historical identity and coverage boundary</strong><br/>
        <code>oa_underlying_sid</code> 是稳定身份；<code>oa_requested_ticker</code> 是该观测对应的历史别名。20 个 ticker alias 映射到多个 SID，因此长期研究不得只按 ticker 拼接。该数据集不是官方 universe-file 全量，2009–2014 高度稀疏，SPY 本体目前仍为 0 行。
        <br/><code>oa_underlying_sid</code> is the stable identity; <code>oa_requested_ticker</code> is the historical alias associated with the observation. Twenty ticker aliases map to multiple SIDs, so long-history research must not join by ticker alone. This is not the official universe-file lineage, 2009–2014 are highly sparse, and SPY itself currently has zero rows.
      </div>

      <h3 id="spectral-fields" className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>字段字典 / Field dictionary</h3>
      <BilingualDataTable
        columns={[["Field", "字段"], ["Interpretation", "解释"], ["API behavior", "API 行为"]]}
        rows={[
          ["executionperiodseconds", ["Detected execution periodicity in seconds", "检测到的执行周期（秒）"], ["Nullable source value", "源端可为空"]],
          ["executionrayleigh", ["Rayleigh-style periodicity statistic for execution flow", "执行订单流的 Rayleigh 型周期统计量"], ["Returned without rescaling", "不重新缩放，原样返回"]],
          ["executionscore", ["Composite execution-flow signal score", "综合执行订单流信号分数"], ["Useful for ranking; not a probability", "可用于排序；并非概率"]],
          ["executionsigned", ["Source-inferred signed execution indication", "源端推断的有向执行指示"], ["NULL is preserved", "NULL 原样保留"]],
          ["executionsize", ["Source estimate associated with detected execution flow", "与检测到的执行流相关的源端规模估计"], ["Do not infer missing values", "不得推断缺失值"]],
          ["signaturecount", ["Count of detected execution signatures", "检测到的执行特征数量"], ["A positive value indicates detected signatures", "正值表示检测到特征"]],
          ["tradecount", ["Trade count used by the source observation", "源端观测使用的成交笔数"], ["Daily observation field", "日度观测字段"]],
          ["value", ["Source signal value associated with the observation", "该观测对应的源端信号值"], ["Provider semantics preserved", "保留供应商语义"]],
          ["volumedominantperiodseconds", ["Dominant periodicity in the volume spectrum, in seconds", "成交量频谱的主导周期（秒）"], ["Nullable source value", "源端可为空"]],
          ["volumevarianceexplained", ["Share of observed volume variation explained by the dominant component", "主导成分解释的成交量变化比例"], ["NULL is preserved", "NULL 原样保留"]],
          ["oa_underlying_sid", ["Stable historical Equity security identifier", "稳定的历史 Equity 证券标识"], ["Preferred query and join key", "推荐查询与关联键"]],
          ["oa_requested_ticker", ["Ticker alias associated with the observation", "该观测对应的 ticker 历史别名"], ["Not a stable historical key", "不是稳定历史键"]],
          ["source_file / captured_at / row_hash", ["Version provenance and distinct-row identity", "版本来源、时间与不同记录身份"], ["Latest-view provenance remains visible", "latest view 仍显示来源信息"]],
        ]}
      />

      <h2 id="get-post-v1-spectral-tick-flow" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/signals/spectral-tick-flow</h2>
      <DocDesc
        zh="查询 historical-membership latest view。支持 ticker alias 或底层 Equity SID；建议历史研究优先使用 SID。API 只暴露最新逻辑视图，不提供被取代的物理版本。"
        en="Query the historical-membership latest view by ticker alias or underlying Equity SID; SID is preferred for historical research. The API exposes only the latest logical view, not superseded physical versions."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/signals/spectral-tick-flow`} />
      <ParamTable rows={[
        { name: "symbol / symbols", type: "string", required: false, desc: "Requested ticker aliases, comma-separated, maximum 100", zh: "requested ticker 历史别名，逗号分隔，最多 100 个" },
        { name: "sid / sids", type: "string", required: false, desc: "Underlying Equity SIDs, comma-separated, maximum 100; preferred historical identity", zh: "底层 Equity SID，逗号分隔，最多 100 个；推荐作为历史身份" },
        { name: "start", type: "date", required: false, desc: "Inclusive YYYY-MM-DD; defaults to end minus 30 days", zh: "起始日（包含），YYYY-MM-DD；默认 end 前 30 天" },
        { name: "end", type: "date", required: false, desc: "Inclusive YYYY-MM-DD; defaults to today", zh: "结束日（包含），YYYY-MM-DD；默认今天" },
        { name: "limit", type: "integer", required: false, desc: "Default 5,000; maximum 10,000", zh: "默认 5,000，最大 10,000" },
      ]} />
      <DocDesc
        zh="必须提供 symbol/sid，或把无筛选横截面限制在最多 7 个包含首尾的日历日。truncated=true 表示应缩短日期窗口或按 SID 拆分。两条 Spectral endpoint 当前免费，所有有效 Token（含 Free 计划）均可访问已有历史归档，不受行情免费套餐回溯窗口限制。NULL 和 sparse dates 按源端原样返回，不填零、不插值。"
        en="Provide symbol/sid, or keep an unfiltered cross-section to at most seven inclusive calendar days. If truncated=true, narrow the date window or split by SID. Both Spectral endpoints are currently free with any active token, including Free plans, across the available archive without the free market-data lookback window. Source NULLs and sparse dates are preserved without filling or interpolation."
      />
      <p><a href="/research-data" style={{ color: "var(--accent-ink)" }}>研究数据采购 · Research Data checkout →</a></p>
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/signals/spectral-tick-flow?sid=ARNC%20WF6J1S513QZP&start=2020-04-01&end=2020-04-01&limit=10"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response — both valid HWM seam rows are retained
{
  "schema": "spectral_tick_flow_history_v1",
  "scope": "spy_historical_membership",
  "row_count": 2,
  "truncated": false,
  "rows": [
    {
      "symbol": "ARNC.SpectralTickFlowSignal",
      "time": "2020-04-01",
      "executionperiodseconds": 170.7,
      "executionrayleigh": 3.63,
      "executionscore": 7.8,
      "executionsigned": false,
      "executionsize": 5,
      "signaturecount": 0,
      "tradecount": 32162,
      "value": 7.8,
      "volumedominantperiodseconds": 300,
      "volumevarianceexplained": 0.00098,
      "oa_signal_sid": "ARNC.SpectralTickFlowSignal WF6J1S513QZO",
      "oa_underlying_sid": "ARNC WF6J1S513QZP",
      "oa_requested_ticker": "HWM",
      "oa_membership_tickers": "ARNC|HWM",
      "source_file": "spectral_tick_flow_spy_historical_membership_2020.csv",
      "captured_at": "2026-09-19 19:16:43.130",
      "row_hash": "2050873149935201807"
    }
  ]
}`}
      </pre>

      <h2 id="get-v1-spectral-tick-flow-coverage" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET /v1/signals/spectral-tick-flow/coverage</h2>
      <DocDesc
        zh="返回归档总行数、起止日期、distinct dates、SID/ticker 数、SPY 行数、executionsigned NULL 计数和逐年覆盖。2026-09-19 已验证 latest view 为 1,436,047 行、898 个底层 SID、2009-07-30 至 2026-09-18。"
        en="Return total and annual coverage: rows, date bounds, distinct dates, SID/ticker counts, SPY rows, and preserved executionsigned NULLs. As verified on 2026-09-19, the latest view contains 1,436,047 rows across 898 underlying SIDs from 2009-07-30 through 2026-09-18."
      />
      <EndpointBadge method="GET" path={`${REST_BASE}/v1/signals/spectral-tick-flow/coverage`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/signals/spectral-tick-flow/coverage"`}
      </pre>
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Response excerpt
{
  "schema": "spectral_tick_flow_coverage_v1",
  "scope": "spy_historical_membership",
  "totals": {
    "rows": "1436047",
    "distinct_dates": "2839",
    "underlying_sids": "898",
    "requested_tickers": "878",
    "spy_rows": "0",
    "execution_signed_nulls": "724",
    "min_date": "2009-07-30",
    "max_date": "2026-09-18"
  },
  "years": [ ... ]
}`}
      </pre>

      <h3 id="spectral-workflows" className="display-title" style={{ fontSize: 27, margin: "0 0 12px" }}>研究工作流 / Research workflows</h3>
      <ProviderFeatures items={[
        ["Daily cross-sectional rank", "Rank eligible SIDs by ExecutionScore after applying a common finite-data mask.", "在共同有限值样本上按 ExecutionScore 对符合条件的 SID 做日度横截面排序。"],
        ["Confirmation filter", "Require SignatureCount > 0 or combine the signal with independent liquidity and risk controls.", "要求 SignatureCount > 0，或与独立流动性及风险约束共同使用。"],
        ["Market-neutral research", "Compare top and bottom cohorts with lagged execution, transaction costs, and survivorship-safe membership.", "使用滞后执行、交易成本和无幸存者偏差的成分关系比较顶部与底部组。"],
        ["Revision audit", "Retain source_file, captured_at, and row_hash in downstream research artifacts.", "在下游研究产物中保留 source_file、captured_at 与 row_hash。"],
      ]} />
      <div className="provider-note">
        <strong>研究而非交易指令 / Research signal, not an order instruction</strong><br/>
        信号不提供收益保证、成交方向认证或可直接执行的订单。回测必须独立处理可交易价格、下单时钟、缺失值、交易成本、公司行动与成分时点。<br/>
        The signal does not guarantee returns, certify trade direction, or provide executable orders. Backtests must independently model investable prices, decision timing, missingness, costs, corporate actions, and membership timing.
      </div>
      <div className="provider-attribution">
        <strong>Provider attribution / 数据来源：</strong> QuantConnect Spectral Tick-Flow Signal. QuantConnect and its marks are the property of their respective owner. Leandata's historical-membership dataset is independently maintained and must not be represented as the official universe-file dataset.
        <br/>数据源为 QuantConnect Spectral Tick-Flow Signal。QuantConnect 名称及标识归其权利人所有。Leandata historical-membership 数据集独立维护，不得表述为官方 universe-file 全量数据。
        <br/><a href="https://www.quantconnect.com/docs/v2/writing-algorithms/datasets/quantconnect/spectral-tick-flow-signal" target="_blank" rel="noreferrer" style={{ color: "var(--accent-ink)" }}>Official dataset documentation / 官方数据文档 ↗</a>
      </div>

      <h2 id="post-v1-history-news" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/history/news</h2>
      <DocDesc
        zh="获取全市场或指定标的的历史新闻文章与快讯，仅限 Premium。支持 max_pages 自动分页，每页返回最多 50 篇。"
        en="Fetch historical news articles. Premium only. Pass max_pages greater than 1 to auto-paginate; each page contains up to 50 articles."
      />
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/history/news`} />
      <ParamTable rows={[
        { name: "symbols",            type: "string",  required: false, desc: "Comma-separated tickers; omit for market-wide news" },
        { name: "start",              type: "string",  required: false, desc: "ISO 8601 start date" },
        { name: "end",                type: "string",  required: false, desc: "ISO 8601 end date" },
        { name: "limit",              type: "integer", required: false, desc: "Articles per page, 1–50 (default: 50)" },
        { name: "sort",               type: "string",  required: false, desc: "asc | desc (default: asc)" },
        { name: "max_pages",          type: "integer", required: false, desc: "Max pages to auto-fetch (default: 1)" },
        { name: "include_content",    type: "boolean", required: false, desc: "Include full article body" },
        { name: "exclude_contentless",type: "boolean", required: false, desc: "Skip articles with empty content" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/history/news \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"AAPL","start":"2024-01-02","end":"2024-01-03","limit":3}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Response
{
  "news": [
    {
      "id": 36445586,
      "headline": "Wedbush's Dan Ives Says, 'Tech Stocks Will Be Up 25% In 2024'",
      "author": "Benzinga Neuro",
      "source": "benzinga",
      "summary": "...",
      "url": "https://www.benzinga.com/...",
      "symbols": ["AAPL", "GOOG", "MSFT"],
      "created_at": "2024-01-02T02:00:46Z",
      "updated_at": "2024-01-02T02:00:46Z",
      "images": [
        { "size": "large", "url": "https://cdn.benzinga.com/..." }
      ]
    }
  ],
  "pages": 1
}`}
      </pre>

      <h2 id="post-v1-stock-history-trade-quote" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/stock/history/trade_quote</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Combined historical trade + quote data for a single stock symbol in one call.
        Fetches trades and quotes in parallel, auto-paginates each leg, and returns them in a single response.
        Cached server-side; repeat calls return <code>X-Cache: DISK_HIT</code>.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>单只股票的合并历史成交与报价数据。服务端并行拉取 trades 和 quotes 自动分页并聚合返回，支持服务端多级缓存。</span>
      </p>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/stock/history/trade_quote`} />
      <ParamTable rows={[
        { name: "symbol", type: "string",  required: true,  desc: "Stock ticker (e.g. AAPL)" },
        { name: "start",  type: "string",  required: true,  desc: "ISO 8601 datetime (e.g. 2026-05-20T13:30:00Z)" },
        { name: "end",    type: "string",  required: true,  desc: "ISO 8601 datetime" },
        { name: "limit",  type: "integer", required: false, desc: "Max records per leg, 1–10000 (default: 1000)" },
        { name: "feed",   type: "string",  required: false, desc: "sip | iex (default: sip with pro account)" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/stock/history/trade_quote \\
  -H "Authorization: Bearer ***" \\
  -H "Content-Type: application/json" \\
  -d '{"symbol":"AAPL","start":"2026-05-20T13:30:00Z","end":"2026-05-20T13:31:00Z","limit":3}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Response
{
  "symbol": "AAPL",
  "start": "2026-05-20T13:30:00Z",
  "end": "2026-05-20T13:31:00Z",
  "feed": "sip",
  "trades": [
    { "c": ["@","I"], "i": 1301, "p": 298.44, "s": 1,
      "t": "2026-05-20T13:30:00.002Z", "x": "K", "z": "C" }
  ],
  "trade_count": 156,
  "quotes": [
    { "ap": 298.45, "as": 200, "bp": 298.43, "bs": 500, "ax": "V", "bx": "Q",
      "t": "2026-05-20T13:30:00.001Z", "c": ["R"], "z": "C" }
  ],
  "quote_count": 312
}`}
      </pre>

            {/* ── Market selector: US / World ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Market · 市场选择</div>
      <h2 id="market-us-world" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Choose your market · 选择市场</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 16px" }}>
        US stock routes are available subject to plan permissions and feed coverage. World coverage starts with CN archive
        slices under <code>/v1/cn/*</code> (live · China plan ¥70/mo, ordinary plans excluded).
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>美股接口受套餐权限和行情覆盖范围约束；世界覆盖从中国 A 股归档（已上线 · China 套餐 ¥70/月）开始。</span>
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 40 }}>
        <a href={DOC_PATHS.marketStocks} style={{ textDecoration: "none", border: "1px solid var(--rule)", borderRadius: 10, padding: "14px 16px", background: "var(--bg-paper)" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink-strong)", marginBottom: 4 }}>美股 US market</div>
          <div style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>/v2/stocks/* · US market data →</div>
        </a>
        <a href={DOC_PATHS.marketCn} style={{ textDecoration: "none", border: "1px solid var(--accent-rule)", borderRadius: 10, padding: "14px 16px", background: "var(--accent-soft)" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--accent-ink)", marginBottom: 4 }}>世界/中国 World · CN <span style={{ fontFamily: "var(--f-mono)", fontSize: 10, border: "1px solid var(--rule-strong)", borderRadius: 3, padding: "1px 5px", marginLeft: 6 }}>¥70/月</span></div>
          <div style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-soft)" }}>/v1/cn/* · archive slice · auto-provisioned →</div>
        </a>
      </div>

      {/* ── Stock Data ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Stock Data</div>

      <h2 id="stock-data-availability" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>US Equities Market Data API</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        All standard stock market-data endpoints below are exposed as authenticated <code>GET</code> routes under <code>{REST_BASE}/v2/stocks/*</code>.
        The proxy adheres to the official US consolidated market-data structure, with authentication, caching, and rate limiting handled transparently.
        Feed availability follows standard market entitlement: <code>iex</code> is the default; <code>sip</code>, <code>delayed_sip</code>, <code>boats</code>, <code>overnight</code>, and <code>otc</code> depend on the requested endpoint and subscription.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>以下股票行情接口均通过标准 <code>GET</code> 路径开放。响应结构遵循官方全市场行情规范，鉴权、多级服务端缓存与并发控制由代理统一处理。</span>
      </p>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 16px" }}>
        Endpoints return JSON; current-data calls may go to a live source on every request. A cache hit, when applicable, is identified by <code>X-Cache: HIT</code>. Always inspect source timestamps.
      </p>

      <div className="provider-source-card" style={{ marginBottom: 28 }}>
        <img className="provider-source-logo" src={PROVIDER_LOGOS.alpaca} alt="US equities market-data feed illustration" loading="lazy" />
        <div>
          <strong style={{ display: "block", fontSize: 15, color: "var(--ink-strong)", marginBottom: 4 }}>美股 US market · bars · quotes · trades · snapshots</strong>
          <div style={{ fontSize: 13, color: "var(--ink-muted)", lineHeight: 1.6 }}>日线与分钟 K 线、报价、逐笔成交、综合快照经同一 Token 提供；feed 与套餐权限见各接口说明。
            <br/><span style={{ color: "var(--ink-soft)", fontSize: 12 }}>Daily and minute bars, quotes, trades and snapshots on one token; feed and plan entitlement per endpoint.</span>
          </div>
        </div>
      </div>

      {STOCK_ENDPOINT_GROUPS.map((group, gi) => (
        <div key={group.title} style={{ marginBottom: gi === STOCK_ENDPOINT_GROUPS.length - 1 ? 48 : 28 }}>
          <h3 id={slugify(group.title)} style={{ fontSize: 17, fontWeight: 500, margin: "0 0 8px", color: "var(--ink-strong)" }}>{group.title}</h3>
          <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 20px" }}>{group.intro}</p>
          {group.endpoints.map(endpoint => <StockEndpointSection key={endpoint.id} endpoint={endpoint} />)}
        </div>
      ))}

      {/* ── Provider Data ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Options Data</div>

      <h2 id="provider-fallback-cache" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "期权接口选择与数据语义" : "Choosing an options endpoint"}</h2>
      <DocDesc
        zh="按业务用途选择已上线接口。合约目录、当前快照、历史查询与 OI 的参数和时间语义不同，不应互相替代："
        en="Choose an available endpoint for your task. Contract discovery, current snapshots, historical records and daily OI use different parameters and clocks; do not substitute one response type for another:"
      />
      <OptionsHistorySunset isZh={isZh} />
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 20 }}>
        <thead><tr><th>Surface</th><th>Route</th><th>Use / 用途</th></tr></thead>
        <tbody>
          {[
            ["Standard options (OCC)",        "/v1beta1/options/*",                                            "Bars, historical trades, latest quotes/trades, snapshots, and chain snapshots. Historical availability begins 2024-02-01."],
            ["Option bars (1Min)",            "/v1/history/options/bars",                                      "Canonical 1Min bars with source and coverage roles reported in the response. Sparse traded-activity fallback is eligible only for ranges starting on or after 2024-02-01; earlier or boundary-crossing ranges fail closed if dense historical coverage is unavailable. /v1/options/bars is an alias."],
            ["Alpaca contract reference", "/v1/options/contracts · /v2/options/contracts", "Current contract terms and available deliverables. Theta /v3/option/list/contracts/* lists quote/trade activity by date, not delivery terms."],
            ["Full snapshots / Greeks",       "/v1/options/snapshots",                                         "Latest quote, trade, Greeks, and implied volatility where available."],
            ["Quote / trade snapshots",       "/v1/options/snapshots/{quote,trade}",                           "Normalized latest quote and trade per OCC contract."],
            ["OI / OHLC snapshots",           "/v3/option/snapshot/open_interest, /v3/option/snapshot/ohlc",    "Exact-contract open-interest and OHLC snapshots."],
            ["Trades / trade+quote history",  "/v1/history/options/{trades,trade_quote}, /v3/option/history/{trade,trade_quote}", "Tick-level OPRA trades from 2016-01-01; trade_quote adds the NBBO at the time of each trade."],
            ["Greeks / IV history",           "/v3/option/history/greeks/{first_order,implied_volatility,eod}", "Interval-sampled first-order Greeks and IV, and end-of-day Greeks including second- and third-order fields, from 2016-01-01."],
            ["Direct options API",            "/v3/option/*",                                                  "Direct parameter endpoints using root, expiration, strike, and right with structured JSON output."],
          ].map(([area, route, behavior], i) => (
            <tr key={i}>
              <td style={{ fontSize: 12, color: "var(--ink-strong)" }}>{area}</td>
              <td style={{ fontFamily: "var(--f-mono)", fontSize: 11 }}>{route}</td>
              <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>{behavior}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        Successful REST responses are cached server-side.
        Response caching depends on the endpoint and source timestamp. <code>X-Cache: HIT</code> identifies a cache hit; other values describe delivery and are not a freshness guarantee. Check each record's timestamp and the endpoint's session/date semantics. Do not build business logic around internal cache-tier labels or assume one TTL for every endpoint.
        <br/>缓存策略按接口区分；命中缓存不代表数据已更新到今天。请检查记录时间及交易日，不要依赖内部缓存层名称或统一 TTL。
      </p>
      <h3 id="standard-rest-examples" style={{ fontSize: 16, fontWeight: 500, margin: "0 0 8px", color: "var(--ink-strong)" }}>Standard REST examples</h3>
      <pre className="code" style={{ marginBottom: 40 }}>
{`# Latest stock quote (Standard REST)
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v2/stocks/quotes/latest?symbols=AAPL&feed=sip"

# Latest crypto quote (Standard REST)
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1beta3/crypto/us/latest/quotes?symbols=BTC%2FUSD"

# Historical stock quotes (Standard REST)
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v2/stocks/quotes?symbols=AAPL&start=2026-05-20T13:30:00Z&end=2026-05-20T14:00:00Z&feed=sip"`}
      </pre>

      <h2 id="post-v1-options-contracts" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET / POST /v1/options/contracts</h2>
      <DocDesc
        zh="查询 Alpaca 当前合约资料。列表请求传 show_deliverables=true 可包含来源提供的交割组成；symbol_or_id 用于查询单张合约。这不是历史时点的合约主数据。Free 用户限最近两个有效到期日。"
        en="Query current Alpaca contract reference. Set show_deliverables=true on list requests for available delivery components; use symbol_or_id for one contract. This is not a historical contract master. Free users are limited to the nearest two eligible expiries."
      />
      <EndpointBadge method="GET / POST" path={`${REST_BASE}/v1/options/contracts`} />
      <ParamTable rows={[
        { name: "underlying_symbols", type: "string", required: false, desc: "Comma-separated equity underlyings; required unless symbol_or_id is supplied.", zh: "正股代码，逗号分隔；与 symbol_or_id 二选一。" },
        { name: "symbol_or_id", type: "string", required: false, desc: "One exact OCC symbol or Alpaca contract ID.", zh: "一张合约的 OCC 代码或 Alpaca 合约 ID。" },
        { name: "provider", type: "string", required: false, desc: "alpaca only; optional. Other values return 400, without provider fallback.", zh: "可省略；仅接受 alpaca，其他值返回 400，不会切换来源。" },
        { name: "show_deliverables", type: "boolean", required: false, desc: "true includes available deliverables in list responses. Exact contract lookup returns the source's contract object.", zh: "true 时列表包含可用的交割组成；单张查询返回来源合约对象。" },
        { name: "expiration_date", type: "date", required: false, desc: "Exact expiry, YYYY-MM-DD; not a reference as-of date.", zh: "精确到期日，不是资料的历史查询时点。" },
        { name: "expiration_date_gte / expiration_date_lte", type: "date", required: false, desc: "Expiry bounds. Set them explicitly for later expiries; Alpaca otherwise defaults to the upcoming weekend.", zh: "到期日范围。查询远月请明确填写；来源默认上限为即将到来的周末。" },
        { name: "root_symbol", type: "string", required: false, desc: "Exact option root, including adjusted roots such as SOUN2.", zh: "期权根代码，可查询 SOUN2 等调整后的代码。" },
        { name: "strike_price_gte / strike_price_lte", type: "number", required: false, desc: "Strike bounds.", zh: "行权价范围。" },
        { name: "type / style / status", type: "string", required: false, desc: "call or put; american or european; active (default) or inactive.", zh: "看涨/看跌、美式/欧式、active（默认）/inactive。" },
        { name: "ppind", type: "boolean", required: false, desc: "Filter penny-program eligibility.", zh: "按最小报价单位计划资格筛选。" },
        { name: "limit", type: "integer", required: false, desc: "1–10000; default 1000.", zh: "每页 1–10000 条，默认 1000。" },
        { name: "page_token", type: "string", required: false, desc: "Pass next_page_token with unchanged filters. Free accounts must use bounded expiry requests instead of pagination.", zh: "后续分页传回 next_page_token，其他条件保持一致。Free 使用限定到期日查询，不开放分页。" },
      ]} />
      <div data-option-reference-note className="card" style={{ padding: "14px 16px", marginBottom: 20 }}>
        <h3>{isZh ? "交割信息与更新时间" : "Delivery terms and freshness"}</h3>
        <p>{isZh ? "deliverables 来自 Alpaca，可能缺失、滞后，或尚未反映最新公司行动。它不是 LeanData 对合约交割条款的独立确认。HTTP 请求成功或缓存更新，不代表每个字段都是最新。" : "Alpaca deliverables may be missing, stale, or not yet reflect a recent corporate action. They are not an independent LeanData confirmation of delivery terms. A successful request or refreshed cache does not establish freshness of every field."}</p>
        <p>{isZh ? "equity 的 amount 是每张合约交割股数，cash 的 amount 是相应币种的现金金额。multiplier=100 或股数为 100，都不足以单独证明合约未调整。delayed_settlement 指交割结算是否延期，不表示数据是否延迟。" : "For equity components, amount is shares delivered per contract; for cash it is an amount in the indicated currency. multiplier=100 or a 100-share amount alone does not prove an unadjusted contract. delayed_settlement concerns settlement delay, not data latency."}</p>
        <p>{isZh ? "金额未知且交割延期时，上游可能返回 amount=0、delayed_settlement=true；不要将其视为已确认的零交割。OI 和收盘价分别查看 open_interest_date、close_price_date；交割信息没有独立的更新时间字段。" : "An undetermined amount can be returned as amount=0 with delayed_settlement=true; do not treat it as confirmed zero delivery. Check open_interest_date and close_price_date separately. Deliverables have no independent update timestamp in this response."}</p>
        <p>{isZh ? "v2 原生别名同样使用 Alpaca。Theta 的 quote/trade 合约列表只表示指定日期存在相应行情记录，不提供交割组成、调整状态或结算条款。两个来源不会互相补填这些字段。" : "The native v2 alias also uses Alpaca. Theta quote/trade contract lists identify activity on a date; they do not supply deliverables, adjusted status or settlement terms. These fields are not filled from one provider into the other."}</p>
        <p>{isZh ? "本接口不提供独立的 standard/adjusted 认证、OCC 公告关联、生效时刻或券商行权截止时间。涉及公司行动或到期处理，请核对官方公告及券商规则。" : "This endpoint does not certify standard/adjusted status or supply OCC memo links, effective timestamps or broker exercise cutoffs. Check official notices and broker rules for corporate actions and expiry handling."}</p>
        <p>
          <a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://docs.alpaca.markets/us/reference/get-options-contracts" target="_blank" rel="noopener noreferrer">Alpaca contract reference</a>{" · "}
          <a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://docs.alpaca.markets/us/changelog/2026-10-07-option-deliverable-amount-c94a723" target="_blank" rel="noopener noreferrer">Alpaca delayed amounts</a>{" · "}
          <a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://infomemo.theocc.com/infomemo/search-memo" target="_blank" rel="noopener noreferrer">OCC adjustment notices</a>{" · "}
          <a style={{ color: "#2563eb", textDecoration: "underline" }} href="https://www.theocc.com/clearance-and-settlement/clearing/equity-options-product-specifications" target="_blank" rel="noopener noreferrer">OCC equity option specifications</a>
        </p>
      </div>
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/options/contracts \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"underlying_symbols":"AAPL","expiration_date":"2026-11-20","show_deliverables":true,"limit":2}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "option_contracts": [
    {
      "symbol":           "AAPL261120C00110000",
      "name":             "AAPL Nov 20 2026 110 Call",
      "status":           "active",
      "tradable":         true,
      "type":             "call",
      "style":            "american",
      "strike_price":     "110",
      "expiration_date":  "2026-11-20",
      "root_symbol":      "AAPL",
      "underlying_symbol":"AAPL",
      "multiplier":       "100",
      "deliverables": [{"type":"equity","symbol":"AAPL","amount":"100","allocation_percentage":"100","settlement_type":"T+1","settlement_method":"CCC","delayed_settlement":false}],
      "open_interest":    "3",
      "open_interest_date":"2026-10-14",
      "close_price":      "192.05",
      "close_price_date": "2026-10-15"
    }
  ],
  "next_page_token": null
}`}
      </pre>

      <div className="eyebrow" style={{ marginBottom: 6, marginTop: 32, fontSize: 11, color: "var(--ink-soft)" }}>Options Data · History</div>
      <OptionsHistorySunset isZh={isZh} />
      <h2 id="post-v1-history-options-bars" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/history/options/bars</h2>
      <DocDesc
        zh="按 OCC 合约代码查询期权历史 OHLCV K 线数据。接口统一返回标准 1 分钟（1Min）分辨率，多周期聚合请在客户端进行重采样（如 pandas.resample）。"
        en="Historical OHLCV bars for OCC option contracts. The canonical route is /v1/history/options/bars. The response is standard 1Min resolution; multi-period requests are normalized to 1Min."
      />
      <div style={{ background: "#fff3cd", border: "1px solid #ffc107", borderRadius: 8, padding: "10px 14px", margin: "0 0 12px", fontSize: 12 }}>
        <strong>{"\u2139\uFE0F"} Coverage note:</strong> Canonical <code>1Min</code> option bars are supported. Inspect <code>provider</code>, <code>providers</code>, and <code>coverage_roles</code> for provenance; sparse traded-activity fallback is not complete contract coverage. That fallback is eligible only when <code>start &gt;= 2024-02-01</code>. Requests starting earlier, including ranges crossing the boundary, require dense historical coverage and fail closed with HTTP <code>502</code> when it is unavailable.
        <br/><span style={{ color: "var(--ink-soft)" }}>覆盖说明：规范 <code>1Min</code> 期权 K 线已支持。请检查 <code>provider</code>、<code>providers</code> 和 <code>coverage_roles</code> 判断来源；稀疏成交回退不代表完整合约覆盖。该回退仅适用于 <code>start &gt;= 2024-02-01</code>。更早开始、包括跨过边界的请求需要完整历史覆盖；不可用时会以 HTTP <code>502</code> 失败关闭。</span>
      </div>
      <div style={{ background: "#fff8e1", border: "1px solid #f0c36d", borderRadius: 8, padding: "10px 14px", margin: "0 0 12px", fontSize: 12 }}>
        <strong>{"\u26A0\uFE0F"} Fixed-granularity warning:</strong> The wrapper always returns <code>1Min</code>. Legacy inputs such as <code>5Min</code>, <code>15Min</code>, <code>30Min</code>, or <code>1Hour</code> are normalized to <code>1Min</code>; there is no server-side aggregate. Basic has no plan-specific request-size budget. Provider limits and proxy runtime limits still apply; on <code>429</code> wait and retry with exponential backoff.
        <br/><span style={{ color: "var(--ink-soft)" }}>固定粒度警告：此 wrapper 永远返回 <code>1Min</code>。<code>5Min</code> 等旧参数只归一化为 <code>1Min</code>，不提供服务端聚合；Basic 不设套餐专属的请求大小预算。上游限制和 proxy 运行时限制仍然生效；收到 <code>429</code> 请等待并指数退避重试。</span>
      </div>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/history/options/bars`} />
      <ParamTable rows={[
        { name: "symbols",   type: "string",  required: true,  desc: "OCC symbol(s), comma-separated", zh: "OCC 标准期权代码（如 AAPL260620C00200000），逗号分隔" },
        { name: "start",     type: "string",  required: true,  desc: "ISO 8601 date", zh: "起始日期（包含，ISO 8601 格式）" },
        { name: "end",       type: "string",  required: true,  desc: "ISO 8601 date", zh: "截止日期（包含，ISO 8601 格式）" },
        { name: "timeframe", type: "string",  required: false, desc: "Output is standard 1Min. Multi-minute requests are normalized to 1Min.", zh: "K 线周期（统一返回 1Min 标准分钟线）" },
        { name: "limit",     type: "integer", required: false, desc: "Bars per page, 1–10000 (default: 10000)", zh: "单页条数上限（1-10000，默认 10000）" },
        { name: "max_pages", type: "integer", required: false, desc: "Max pagination pages (default: 100)", zh: "自动分页最大页数（默认 100）" },
      ]} />
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 12px" }}>
        OCC symbol format: <code>{"<ROOT><YYMMDD><C|P><8-digit-strike>"}</code> — strike is in thousandths of a dollar, zero-padded to 8 digits.
        Example: AAPL $200 call expiring 2026-06-20 → <code>AAPL260620C00200000</code>
      </p>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// With explicit OCC symbol
curl -X POST ${REST_BASE}/v1/history/options/bars \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"AAPL260620C00200000","start":"2025-05-01","end":"2025-05-15","timeframe":"1Min"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "bars": {
    "AAPL260620C00200000": [
      { "o": 14.50, "h": 15.20, "l": 14.10, "c": 14.85, "v": 320, "t": "2025-05-01T..." }
    ]
  },
  "pages": 1
}`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Client-side 5-minute resampling (pandas)
frame["t"] = pd.to_datetime(frame["t"], utc=True)
bars_5m = (frame.set_index("t").resample("5min")
  .agg({"o":"first","h":"max","l":"min","c":"last","v":"sum","n":"sum"})
  .dropna(subset=["o","h","l","c"]))`}
      </pre>

      <h2 id="post-v1-options-open-interest" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/options/open_interest</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Historical open interest for an exact option contract over a bounded date range.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>按日期范围查询指定期权合约的历史未平仓合约数（Open Interest）。必须提供具体到期日与行权价。</span>
      </p>
      <div style={{ background: "var(--surface-subtle)", padding: "10px 14px", borderRadius: 6, marginBottom: 14, fontSize: 13, borderLeft: "3px solid var(--accent-ink)" }}>
        <strong>Exact Contract Required / 必须指定确切合约:</strong> To prevent server memory pressure, wildcard (<code>*</code>) queries across entire option chains are rejected with HTTP <code>422 native_request_budget_exceeded</code>. Date span is capped at 31 days. Please query specific contracts individually and schedule bulk history queries outside regular trading hours.
        <br/><span style={{ color: "var(--ink-muted)" }}>为保障服务端内存安全，全链通配符（<code>*</code>）请求将被拒绝（返回 HTTP <code>422</code>）。单次日期跨度上限为 31 天。批量全链历史回补请逐个合约发起，并建议安排在美股常规交易时段外。</span>
      </div>
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/options/open_interest`} />
      <p>Dates select source report days. A report published around 06:30 New York time represents the previous trading session's closing OI. The source timestamp, effective trading day and your retrieval time are separate clocks; missing records are not zero. See Latest OI for a current-contract example.<br/>查询日期按报告日选择；报告时间、有效交易日、获取时间应分别保存。</p>
      <ParamTable rows={[
        { name: "symbol",       type: "string",  required: true,  desc: "Root ticker (e.g. AAPL)" },
        { name: "start",        type: "string",  required: true,  desc: "ISO 8601 date (max 31 days span)" },
        { name: "end",          type: "string",  required: true,  desc: "ISO 8601 date" },
        { name: "expiration",   type: "string",  required: true,  desc: "Exact expiry date (e.g. 2025-04-17). Wildcard * is rejected." },
        { name: "strike",       type: "number",  required: true,  desc: "Exact strike price (e.g. 170.0). Wildcard * is rejected." },
        { name: "right",        type: "string",  required: false, desc: "call | put | both (default: both)" },
        { name: "max_dte",      type: "integer", required: false, desc: "Max days-to-expiry filter" },
        { name: "strike_range", type: "integer", required: false, desc: "ATM ± N strikes filter" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/options/open_interest \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbol":"AAPL","start":"2025-01-02","end":"2025-01-05","expiration":"2025-04-17","strike":170.0,"right":"call"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "count": 1,
  "data": [
    {
      "symbol":        "AAPL",
      "expiration":    "2025-04-17",
      "strike":        170.0,
      "right":         "CALL",
      "timestamp":     "2025-01-02T06:30:15-05:00",
      "open_interest": 116
    }
  ]
}`}
      </pre>

      <h2 id="post-v1-history-options-eod" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/history/options/eod</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        End-of-day OHLC summary for exact option contracts: open/high/low/close, volume, bid/ask spread, and trade count per contract per day. Supports <code>GET</code> (query parameters) and <code>POST</code> (JSON body).
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>期权合约日终（EOD）行情汇总，包含开高低收、成交量、买卖盘报价及成交笔数。必须指定具体到期日与行权价。</span>
      </p>
      <div style={{ background: "var(--surface-subtle)", padding: "10px 14px", borderRadius: 6, marginBottom: 14, fontSize: 13, borderLeft: "3px solid var(--accent-ink)" }}>
        <strong>Exact Contract Required / 必须指定确切合约:</strong> Wildcard (<code>*</code>) queries across entire option chains are rejected with HTTP <code>422 native_request_budget_exceeded</code>. Date span is capped at 31 days. Please query specific contracts individually and schedule bulk history queries outside regular trading hours.
        <br/><span style={{ color: "var(--ink-muted)" }}>为保障服务端内存安全，全链通配符（<code>*</code>）请求将被拒绝（返回 HTTP <code>422</code>）。单次日期跨度上限为 31 天。批量全链历史回补请逐个合约发起，并建议安排在美股常规交易时段外。</span>
      </div>
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/history/options/eod`} />
      <ParamTable rows={[
        { name: "symbol",       type: "string",  required: true,  desc: "Root ticker (e.g. AAPL)" },
        { name: "start",        type: "string",  required: true,  desc: "ISO 8601 date (max 31 days span)" },
        { name: "end",          type: "string",  required: true,  desc: "ISO 8601 date" },
        { name: "expiration",   type: "string",  required: true,  desc: "Exact expiry (e.g. 2025-04-17). Wildcard * is rejected." },
        { name: "strike",       type: "number",  required: true,  desc: "Exact strike (e.g. 170.0). Wildcard * is rejected." },
        { name: "right",        type: "string",  required: false, desc: "call | put | both (default: both)" },
        { name: "max_dte",      type: "integer", required: false, desc: "Max days-to-expiry filter" },
        { name: "strike_range", type: "integer", required: false, desc: "ATM ± N strikes filter" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`# POST
curl -X POST ${REST_BASE}/v1/history/options/eod \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbol":"AAPL","start":"2025-01-02","end":"2025-01-03","expiration":"2025-04-17","strike":170.0,"right":"call"}'

# GET
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/history/options/eod?symbol=AAPL&start=2025-01-02&end=2025-01-03&expiration=2025-04-17&strike=170.0&right=call"`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response — each record is one contract on one trading day
{
  "count": 820,
  "data": [
    {
      "symbol":     "AAPL",
      "expiration": "2025-04-17",
      "strike":     170.0,
      "right":      "CALL",
      "open":  75.21, "high":  75.21, "low":  75.21, "close": 75.21,
      "volume": 2,  "count": 1,
      "bid": 75.45, "bid_size": 83,
      "ask": 75.70, "ask_size": 30,
      "created":    "2025-01-02T17:15:44-05:00",
      "last_trade": "2025-01-02T14:43:52-05:00"
    }
  ]
}`}
      </pre>
      <h3 id="eod-python-example" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Python example — fetch OHLC for near-term calls</h3>
      <pre className="code" style={{ marginBottom: 48 }}>
{`import requests

resp = requests.post(
    "${REST_BASE}/v1/history/options/eod",
    headers={"Authorization": "Bearer <TOKEN>"},
    json={
        "symbol": "AAPL",
        "start":  "2025-01-02",
        "end":    "2025-01-10",
        "right":  "call",
        "max_dte": 30,
        "strike_range": 5      # ATM ± 5 strikes
    }
)
data = resp.json()
print(f"{data['count']} records")
for row in data["data"][:5]:
    print(f"  {row['expiration']} {row['strike']}C  "
          f"O={row['open']} H={row['high']} L={row['low']} C={row['close']}  "
          f"vol={row['volume']}")`}
      </pre>

      <h2 id="post-v1-history-options-trades" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/history/options/trades</h2>
      <DocDesc
        zh="按 OCC 合约代码查询历史期权逐笔成交。数据为逐笔 OPRA 成交（provider: thetadata），历史从 2016-01-01 起，不再受单页 1 万笔限制。主数据源还没有某天的数据时（例如每天美东 00:00–01:45 重置期间），2024-02-01 之后的区间会改用备用成交源，并在 providers/coverage_roles 中标明。"
        en="Historical option trade ticks by OCC symbol. Trades are tick-level OPRA data (provider: thetadata) from 2016-01-01, with no single-page 10,000-trade limit. When the primary source has no data for a day yet (for example during its nightly reset, 00:00–01:45 New York time), ranges on or after 2024-02-01 fall back to a secondary trade feed, labelled in providers/coverage_roles."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/history/options/trades`} />
      <ParamTable rows={[
        { name: "symbols", type: "string", required: true, desc: "Comma-separated OCC option symbols", zh: "逗号分隔的 OCC 合约代码" },
        { name: "start",   type: "string", required: true, desc: "Start date or ISO 8601 datetime", zh: "开始日期或 ISO 8601 时间" },
        { name: "end",     type: "string", required: true, desc: "End date or ISO 8601 datetime", zh: "结束日期或 ISO 8601 时间" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/history/options/trades?symbols=SPY261218C00680000&start=2026-12-08&end=2026-12-08"`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response — trades keyed by OCC symbol (times are New York time)
{
  "provider": "thetadata",
  "providers": { "SPY261218C00680000": "thetadata" },
  "coverage_roles": { "SPY261218C00680000": "contract_dense_primary" },
  "trades": {
    "SPY261218C00680000": [
      { "t": "2026-12-08T12:57:19.121000-05:00", "x": "6", "p": 45.4, "s": 10, "c": ["130"], "i": 1827058794, "sequence": 1827058794 }
    ]
  },
  "next_page_token": null
}`}
      </pre>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 40px" }}>
        In thetadata rows, <code>x</code> is the OPRA exchange code and <code>c</code> the OPRA condition code, both as numeric strings. Fallback rows keep letter codes; check <code>providers</code> before mixing them.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>thetadata 数据中 x 为 OPRA 交易所代码、c 为 OPRA 成交条件代码（数字字符串）；备用来源数据仍是字母代码，混用前请先看 providers。</span>
      </p>

      <h2 id="post-v1-history-options-trade-quote" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v1/history/options/trade_quote</h2>
      <DocDesc
        zh="单个 OCC 合约的逐笔成交，每笔附带成交时刻的 NBBO 买卖盘（bid/ask 及其数量、交易所、条件）。适合计算成交相对报价的位置（买方/卖方主动）和有效价差。返回格式与 /v3/option/history/trade_quote 相同。整条期权链请直接用 v3 接口。"
        en="Every trade of one OCC contract, each with the NBBO at the time of the trade (bid/ask, sizes, exchanges and conditions). Use it to place trades relative to the quote (buyer- or seller-initiated) or to measure effective spreads. The response matches /v3/option/history/trade_quote; use the v3 endpoint for a whole chain."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v1/history/options/trade_quote`} />
      <ParamTable rows={[
        { name: "symbol",     type: "string", required: true,  desc: "Exactly one OCC contract, e.g. SPY261218C00680000", zh: "一个 OCC 合约代码，如 SPY261218C00680000" },
        { name: "date",       type: "string", required: false, desc: "Single session (YYYYMMDD or YYYY-MM-DD)", zh: "单个交易日（YYYYMMDD 或 YYYY-MM-DD）" },
        { name: "start / end",type: "string", required: false, desc: "Date range instead of date, up to 31 days", zh: "日期区间（替代 date），最多 31 天" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v1/history/options/trade_quote?symbol=SPY261218C00680000&date=20261208"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "endpoint": "/v3/option/history/trade_quote",
  "method": "option_history_trade_quote",
  "provider": "thetadata",
  "count": 5,
  "data": [
    {
      "symbol": "SPY", "expiration": "2026-12-18", "strike": 680.0, "right": "CALL",
      "timestamp": "2026-12-08T12:57:19.121000-05:00", "sequence": 1827058794,
      "price": 45.4, "size": 10, "exchange": 6, "condition": 130,
      "ext_condition1": 255, "ext_condition2": 255, "ext_condition3": 255, "ext_condition4": 255,
      "condition_flags": 0, "price_flags": 0, "volume_type": 0, "records_back": 0,
      "quote_timestamp": "2026-12-08T12:57:18.075000-05:00",
      "bid": 44.45, "bid_size": 156, "bid_exchange": 5, "bid_condition": 50,
      "ask": 46.71, "ask_size": 157, "ask_exchange": 5, "ask_condition": 50
    }
  ]
}`}
      </pre>

      {/* ── Snapshots ── */}
      <div className="eyebrow" style={{ marginBottom: 6, marginTop: 48, fontSize: 11, color: "var(--ink-soft)" }}>Options Data · Snapshots</div>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 24px" }}>
        Quote/trade snapshot endpoints return the latest available market observations. Latest does not mean every field is current; inspect source timestamps. OI is a separate daily report, not a field guaranteed in a general market snapshot.
        Quote/trade snapshots accept OCC symbols obtained from <code>/v1/options/contracts</code>. Native OI queries use exact symbol, expiration, strike and right instead.
      </p>

      <h2 id="post-v1-options-snapshots" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/options/snapshots</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Full snapshot per contract: latest trade, latest quote, greeks (delta, gamma, theta, vega, rho), and implied volatility.
        Use the sub-endpoints below when you only need a specific slice.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>单个合约的全量实时快照：包含最新成交、最新报价、希腊字母风险指标（Delta, Gamma, Theta, Vega, Rho）及隐含波动率（IV）。</span>
      </p>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/options/snapshots`} />
      <ParamTable rows={[
        { name: "symbols", type: "string",  required: true,  desc: "Comma-separated OCC option symbols (max 1000 per request)" },
        { name: "feed",    type: "string",  required: false, desc: "opra | indicative (default: opra for pro, indicative otherwise)" },
        { name: "limit",   type: "integer", required: false, desc: "1–1000 (default: 100)" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/options/snapshots \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"AAPL260620C00200000","feed":"indicative"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response — snapshots keyed by OCC symbol
{
  "snapshots": {
    "AAPL260620C00200000": {
      "greeks": {
        "delta": 0.7521,
        "gamma": 0.0624,
        "theta": -0.2848,
        "vega": 0.0475,
        "rho": 0.0099
      },
      "impliedVolatility": 0.3372,
      "latestQuote": {
        "ap": 4.30, "as": 91, "ax": "B",
        "bp": 4.15, "bs": 16, "bx": "C",
        "c": "A",
        "t": "2024-04-22T19:59:59.992734208Z"
      },
      "latestTrade": {
        "p": 4.10, "s": 1, "t": "2024-04-22T19:57:32.589554432Z",
        "c": "I", "x": "A"
      }
    }
  },
  "next_page_token": null
}`}
      </pre>

      <h2 id="post-v1-options-snapshots-quote" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/options/snapshots/quote</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Latest NBBO quote per contract, normalized to <code>snapshots[OCC].latestQuote</code>.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>期权合约最新 NBBO 报价，统一归一化到 snapshots[OCC].latestQuote。</span>
      </p>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/options/snapshots/quote`} />
      <ParamTable rows={[
        { name: "symbols", type: "string",  required: true,  desc: "Comma-separated OCC option symbols (max 1000 per request)" },
        { name: "feed",    type: "string",  required: false, desc: "opra | indicative (default follows account entitlement)" },
        { name: "limit",   type: "integer", required: false, desc: "1–1000 (default: 100)" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/options/snapshots/quote \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"AAPL260522C00110000","feed":"indicative"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response
{
  "snapshots": {
    "AAPL260522C00110000": {
      "latestQuote": {
        "ap": 200.10, "as": 101, "ax": "9",
        "bp": 197.35, "bs": 101, "bx": "9",
        "t": "2026-05-22T15:59:59.965Z"
      }
    }
  }
}`}
      </pre>
      <h3 id="quote-python-example" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Python example — bid/ask spread</h3>
      <pre className="code" style={{ marginBottom: 40 }}>
{`import requests

resp = requests.post(
    "${REST_BASE}/v1/options/snapshots/quote",
    headers={"Authorization": "Bearer <TOKEN>"},
    json={"symbols": "AAPL260620C00200000", "feed": "indicative"}
)
for sym, snap in resp.json()["snapshots"].items():
    q = snap["latestQuote"]
    spread = q["ap"] - q["bp"]
    print(f"{sym}  bid={q['bp']}  ask={q['ap']}  spread={spread:.2f}")`}
      </pre>

      <h2 id="post-v1-options-snapshots-trade" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/options/snapshots/trade</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Latest trade per contract, normalized to <code>snapshots[OCC].latestTrade</code>.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>期权合约最新成交，归一化到 snapshots[OCC].latestTrade。</span>
      </p>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/options/snapshots/trade`} />
      <ParamTable rows={[
        { name: "symbols", type: "string",  required: true,  desc: "Comma-separated OCC option symbols (max 100 per request)" },
        { name: "feed",    type: "string",  required: false, desc: "opra | indicative (default follows account entitlement)" },
      ]} />
      <pre className="code" style={{ marginBottom: 40 }}>
{`curl -X POST ${REST_BASE}/v1/options/snapshots/trade \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"AAPL260522C00110000","feed":"indicative"}'`}
      </pre>

      <h2 id="option-oi-latest" className="display-title" style={{ fontSize: 28 }}>Latest open interest / 最新未平仓量</h2>
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/snapshot/open_interest`} />
      <p>Use exact <code>symbol</code>, <code>expiration</code>, <code>strike</code> and an explicit <code>right=call|put</code>. Discover an active contract first; do not copy an expired OCC symbol from an example into a current snapshot request.<br/>先查询有效合约，再按具体标的、到期日、行权价和方向查询 OI。示例中的旧合约不能用于当前快照。</p>
      <p>OI is a daily report, normally published around 06:30 America/New_York, representing the end of the previous trading session. This is an expected publication window, not a guaranteed availability time for every contract. <code>timestamp</code> is the source report time with an explicit offset, not API arrival time. For example, <code>2026-10-15T06:30:02-04:00</code> corresponds to OI at the close of October 14. Keep report time, effective trading day and retrieval time separately; missing records are not zero. Map report dates through the exchange calendar, including holidays.<br/>OI 是日度报告，不是盘中实时持仓。请分别保存来源报告时间、对应交易日和客户端获取时间。必须检查返回时间是否足够新；缺失记录不能当作 OI 为零。</p>
      <pre className="code">{`import os
from datetime import datetime, timezone
import requests

with requests.Session() as client:
    client.trust_env = False
    client.headers["Authorization"] = "Bearer " + os.environ["LEANDATA_TOKEN"]
    def query(path, params):
        response = client.get("https://api.leandata.uk" + path,
            params=params, timeout=45, allow_redirects=False)
        if response.status_code != 200:
            rid = response.headers.get("X-Request-Id", "unknown")
            raise RuntimeError(f"HTTP {response.status_code}; request_id={rid}")
        return response.json()

    contracts = query("/v1/options/contracts",
        {"underlying_symbols": "AAPL", "type": "call", "limit": 1})["option_contracts"]
    if not contracts:
        raise RuntimeError("No active contract returned")
    contract = contracts[0]
    result = query("/v3/option/snapshot/open_interest", {
        "symbol": "AAPL", "expiration": contract["expiration_date"],
        "strike": contract["strike_price"], "right": contract["type"],
    })
    retrieved_at = datetime.now(timezone.utc).isoformat()
    if not result.get("data"):
        print("No OI record returned; do not substitute zero")
    for row in result.get("data", []):
        print(row["timestamp"], row["open_interest"], retrieved_at)
    # Empty/stale data is unavailable; never substitute zero.`}</pre>
      <p>Historical OI uses <code>/v1/options/open_interest</code> with <code>start</code>/<code>end</code>, or <code>/v3/option/history/open_interest</code> with <code>start_date</code>/<code>end_date</code>. Date selection refers to source report dates; a historical request is not proof of original point-in-time availability.<br/>历史 OI 的日期选择按来源报告日解释，历史查询本身不证明原始时点可用性。</p>

      <h2 id="post-v1-options-snapshots-open-interest" className="display-title" style={{ fontSize: 28 }}>OI compatibility route / OI 兼容路径</h2>
      <p><code>/v1/options/snapshots/open_interest</code> is not an implemented OI interface. It previously returned a general market snapshot without OI; do not treat that response as open interest. Use <code>/v3/option/snapshot/open_interest</code> above.<br/>该兼容路径尚未实现 OI 查询，旧响应中的普通行情快照不能用作 OI。请使用上面的正式查询接口。</p>

      <h2 id="post-v1-options-snapshots-expiry" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/options/snapshots/expiry</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Convenience endpoint: fetches <em>all</em> contracts for an underlying on a specific expiry date and returns their snapshots in one call.
        Resolves the contract list and batches snapshot requests automatically.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>便捷接口：一次性获取指定标的在特定到期日的所有合约快照（自动解析合约链并批量请求快照）。</span>
      </p>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/options/snapshots/expiry`} />
      <ParamTable rows={[
        { name: "underlying", type: "string", required: true,  desc: "Root ticker (e.g. AAPL)" },
        { name: "expiry",     type: "string", required: true,  desc: "Expiration date YYYY-MM-DD" },
        { name: "feed",       type: "string", required: false, desc: "opra | indicative (default: opra)" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/options/snapshots/expiry \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"underlying":"AAPL","expiry":"2026-05-22","feed":"indicative"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response
{
  "count": 42,
  "contracts": [ { "symbol": "AAPL260522C00110000", ... } ],
  "snapshots": {
    "AAPL260522C00110000": { "greeks": {...}, "latestQuote": {...} }
  }
}`}
      </pre>
      <h3 id="expiry-python-example" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Python example — scan all contracts for a Friday expiry</h3>
      <pre className="code" style={{ marginBottom: 48 }}>
{`import requests

resp = requests.post(
    "${REST_BASE}/v1/options/snapshots/expiry",
    headers={"Authorization": "Bearer <TOKEN>"},
    json={"underlying": "AAPL", "expiry": "2026-05-29", "feed": "indicative"}
)
data = resp.json()
print(f"{data['count']} contracts for AAPL 2026-05-29")
for sym, snap in data["snapshots"].items():
    g = snap.get("greeks", {})
    q = snap.get("latestQuote", {})
    print(f"  {sym}  delta={g.get('delta','—')}  bid={q.get('bp','—')}  ask={q.get('ap','—')}")`}
      </pre>

      {/* ── Direct Options API ── */}
      <div className="eyebrow" style={{ marginBottom: 6, marginTop: 48, fontSize: 11, color: "var(--ink-soft)" }}>Options Data · Direct API</div>
      <h2 id="post-v3-option-direct-value" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/* (Direct Options API)</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Direct parameter endpoints for querying options data using root ticker, expiration (YYMMDD), strike, and right (C/P) instead of OCC symbols.
        Supports both <code>GET</code> query parameters and <code>POST</code> JSON bodies, with structured JSON responses. Cache behavior is endpoint-specific.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>期权原生参数查询接口：支持直接使用标的代码、到期日（YYMMDD）、行权价与权利类型（C/P）组合查询，无需拼接 OCC 字符串。支持 GET 与 POST。</span>
      </p>
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/...`} />
      <OptionsHistorySunset isZh={isZh} />
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 20 }}>
        <thead><tr><th>Endpoint</th><th>Required access</th><th>Notes</th></tr></thead>
        <tbody>
          {[
            ["/v3/option/list/symbols",          "Options contracts", "List option root symbols"],
            ["/v3/option/list/dates/quote",      "Options contracts", "Available quote dates"],
            ["/v3/option/list/dates/trade",      "Options contracts", "Available trade dates as list metadata"],
            ["/v3/option/list/expirations",      "Options contracts", "Expirations for a root"],
            ["/v3/option/list/strikes",          "Options contracts", "Strikes for root/expiration"],
            ["/v3/option/list/contracts/quote",  "Options contracts", "Contract list by quote availability"],
            ["/v3/option/list/contracts/trade",  "Options contracts", "Contract list by trade availability"],
            ["/v3/option/snapshot/ohlc",         "Options snapshots", "Latest OHLC snapshot"],
            ["/v3/option/snapshot/quote",        "Options snapshots", "Latest NBBO quote snapshot"],
            ["/v3/option/snapshot/open_interest","Options snapshots", "Latest open-interest snapshot"],
            ["/v3/option/snapshot/trade",        "Options snapshots", "Last trade of the session (real time)"],
            ["/v3/option/snapshot/greeks/first_order", "Options snapshots", "Current first-order Greeks and IV (real time)"],
            ["/v3/option/snapshot/greeks/implied_volatility", "Options snapshots", "Current bid / mid / ask IV (real time)"],
            ["/v3/option/history/eod",           "Options history",   "Daily EOD summary"],
            ["/v3/option/history/ohlc",          "Options history",   "Historical OHLC bars"],
            ["/v3/option/history/quote",         "Options history",   "Historical quotes"],
            ["/v3/option/history/open_interest", "Options history",   "Historical open interest"],
            ["/v3/option/at_time/quote",         "Options history",   "Quote at a timestamp"],
            ["/v3/option/history/trade",         "Options history",   "Every OPRA trade (tick level, 2016+)"],
            ["/v3/option/history/trade_quote",   "Options history",   "Every trade with the NBBO at trade time"],
            ["/v3/option/history/greeks/first_order", "Options history", "First-order Greeks and IV sampled by interval"],
            ["/v3/option/history/greeks/implied_volatility", "Options history", "Bid / mid / ask IV sampled by interval"],
            ["/v3/option/history/greeks/eod",    "Options history",   "End-of-day Greeks incl. second/third order"],
          ].map(([endpoint, access, notes], i) => (
            <tr key={i}>
              <td style={{ fontFamily: "var(--f-mono)", fontSize: 11 }}>{endpoint}</td>
              <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>{access}</td>
              <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>{notes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 id="post-v3-option-history-ohlc" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Historical OHLC example</h3>
      <pre className="code" style={{ marginBottom: 12 }}>
{`# GET — query parameters
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/history/ohlc?root=AAPL&exp=260620&strike=200.0&right=C&start_date=20250102&end_date=20250103"

# POST — JSON body
curl -X POST ${REST_BASE}/v3/option/history/ohlc \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"root":"AAPL","exp":260620,"strike":200.0,"right":"C","start_date":20250102,"end_date":20250103}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "ohlc": [
    { "date": 20250102, "open": 14.50, "high": 15.20, "low": 14.10, "close": 14.85, "volume": 320 }
  ]
}`}
      </pre>
      <h3 id="post-v3-option-snapshot-ohlc" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Snapshot OHLC example</h3>
      <pre className="code" style={{ marginBottom: 48 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/snapshot/ohlc?root=AAPL&exp=260620&strike=200.0&right=C"

// Response
{
  "ohlc": { "open": 14.50, "high": 15.20, "low": 14.10, "close": 14.85, "volume": 320 }
}`}
      </pre>

      <h3 id="post-v3-option-at-time-quote" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Quote at time example</h3>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Last NBBO per contract at one millisecond of the day. Start with an exact contract and bounded date window; whole-chain requests remain subject to endpoint byte and timeout limits.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>返回某日指定时刻每张合约的最新买卖盘。先使用具体合约和短日期窗口；整链请求仍受响应大小及超时限制。</span>
      </p>
      <pre className="code" style={{ marginBottom: 12 }}>
{`# GET — single contract at a specific time of day
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/at_time/quote?root=AAPL&exp=260620&strike=200.0&right=C&start_date=20250102&end_date=20250102&time_of_day=14:30:00"

# GET — whole chain: one request per underlying per day
curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/at_time/quote?symbol=AAPL&expiration=*&strike=*&right=both&date=20250102&time=15:55:00"`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response (whole-chain form returns one row per contract)
{
  "endpoint": "/v3/option/at_time/quote",
  "count": 760,
  "data": [
    { "symbol": "AAPL", "expiration": "2024-11-08", "strike": 220.0, "right": "PUT", "timestamp": "2024-11-04T15:55:00.000-05:00", "bid": 1.20, "ask": 1.30, "bid_size": 10, "ask_size": 12, "midpoint": 1.25 }
  ]
}`}
      </pre>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 48px" }}>
        Rules: <code>time</code> is ET; <code>date</code> is shorthand for the same-day range, and wildcard queries accept a single session only — split multi-day ranges day by day. Enumerate with <code>/v3/option/list/contracts/quote</code> before blind-pulling. Limits: 3 concurrent historical requests per user, 5 req/s, 45 s timeout; back off on <code>429</code>/<code>502</code> and checkpoint client-side so runs resume.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>规则：time 为美东时间；date 等同于当日区间；通配只接受单日，多年区间请逐天拆分。盲拉前先用合约列表枚举。限流：每用户 3 并发、5 请求/秒、45 秒超时；遇到 429/502 请退避重试，客户端做好断点续传。</span>
      </p>

      <h3 id="post-v3-option-history-trade" style={{ fontSize: 16, fontWeight: 500, margin: "20px 0 8px", color: "var(--ink-strong)" }}>Trade and trade+quote history — /v3/option/history/trade, /v3/option/history/trade_quote</h3>
      <DocDesc
        zh="按标的、到期日查询逐笔 OPRA 成交；trade_quote 在每笔成交上附带成交时刻的 NBBO。strike 和 right 可用 * / both 取整条到期日的链，日期最多 31 天。字段见上方 /v1/history/options/trade_quote。"
        en="Every OPRA trade for a root and expiration; trade_quote adds the NBBO at the time of each trade. Use strike=* and right=both for the whole expiration, with up to 31 days per request. Fields are listed under /v1/history/options/trade_quote above."
      />
      <pre className="code" style={{ marginBottom: 40 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/history/trade?root=SPY&expiration=20261218&strike=680&right=call&date=20261208"

curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/history/trade_quote?root=SPY&expiration=20261218&strike=*&right=both&date=20261208"`}
      </pre>

      <h2 id="post-v3-option-snapshot-trade" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/snapshot/trade</h2>
      <DocDesc
        zh="实时最新成交：返回一个合约当日最后一笔 OPRA 成交（价格、数量、交易所、成交条件、时间戳）。必须指定 root、expiration、strike 和 right，不支持整链通配（返回 422）。休市日无数据；快照缓存每天美东午夜清空。"
        en="Real-time last trade: the most recent OPRA trade of the session for one contract (price, size, exchange, condition, timestamp). root, expiration, strike and right are required; whole-chain wildcards return 422. No data on a closed market day; the snapshot cache resets at midnight New York time."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/snapshot/trade`} />
      <ParamTable rows={[
        { name: "root",       type: "string", required: true,  desc: "Underlying root, e.g. SPY", zh: "标的代码，如 SPY" },
        { name: "expiration", type: "string", required: true,  desc: "Exact expiration, YYYYMMDD", zh: "具体到期日，YYYYMMDD" },
        { name: "strike",     type: "string", required: true,  desc: "Exact strike in dollars", zh: "具体行权价（美元）" },
        { name: "right",      type: "string", required: true,  desc: "call | put", zh: "call / put" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/snapshot/trade?root=SPY&expiration=20261211&strike=680&right=call"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response
{
  "endpoint": "/v3/option/snapshot/trade",
  "method": "option_snapshot_trade",
  "count": 1,
  "data": [
    {
      "symbol": "SPY", "expiration": "2026-12-11", "strike": 680.0, "right": "CALL",
      "timestamp": "2026-12-10T15:59:02.272000-05:00",
      "price": 23.51, "size": 1, "exchange": 0, "condition": 18,
      "sequence": -129254053, "records_back": 0
    }
  ]
}`}
      </pre>

      <h2 id="post-v3-option-snapshot-greeks" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/snapshot/greeks/first_order</h2>
      <DocDesc
        zh="实时一阶 Greeks：当前的 delta、theta、vega、rho、epsilon、lambda 和隐含波动率，附带计算所用的 bid/ask 与标的价格及其时间戳。参数与 snapshot/trade 相同，只接受单个合约。收盘后返回当日最后一次计算值。"
        en="Real-time first-order Greeks: current delta, theta, vega, rho, epsilon, lambda and implied volatility, with the bid/ask and underlying price (and its timestamp) used in the calculation. Parameters match snapshot/trade; one exact contract per request. After the close it returns the session's last calculation."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/snapshot/greeks/first_order`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/snapshot/greeks/first_order?root=SPY&expiration=20261211&strike=680&right=call"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response row
{
  "symbol": "SPY", "expiration": "2026-12-11", "strike": 680.0, "right": "CALL",
  "timestamp": "2026-12-10T16:15:00.001000-05:00",
  "bid": 22.42, "ask": 24.97,
  "delta": 0.9005, "theta": -1.6761, "vega": 6.3949, "rho": 1.6516, "epsilon": -1.7158, "lambda": 26.7158,
  "implied_vol": 0.4985, "iv_error": 0.0,
  "underlying_timestamp": "2026-12-10T16:20:33.206000-05:00", "underlying_price": 702.75
}`}
      </pre>

      <h2 id="post-v3-option-snapshot-implied-volatility" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/snapshot/greeks/implied_volatility</h2>
      <DocDesc
        zh="实时隐含波动率：当前 bid、中间价、ask 三档 IV 及标的价格。参数与 snapshot/trade 相同，只接受单个合约。某一档报价无效时该档 IV 为 0。"
        en="Real-time implied volatility from the current bid, midpoint and ask, with the underlying price. Parameters match snapshot/trade; one exact contract per request. A side with an invalid quote reports IV 0."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/snapshot/greeks/implied_volatility`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/snapshot/greeks/implied_volatility?root=SPY&expiration=20261211&strike=680&right=call"`}
      </pre>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 40px" }}>
        Each snapshot request is one upstream request; poll a handful of contracts rather than sweeping a chain, and use the history endpoints after the close for whole-chain work.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>每次快照请求都会实时访问上游。请只轮询少量合约，不要逐个扫描整条链；整链数据请在收盘后用历史接口获取。</span>
      </p>

      <h2 id="post-v3-option-history-greeks" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/history/greeks/first_order</h2>
      <DocDesc
        zh="历史一阶 Greeks：delta、theta、vega、rho、epsilon、lambda 以及隐含波动率，按 interval 在盘中采样（09:30–16:00 美东）。Greeks 用期权和标的的中间价计算，利率默认 SOFR。iv_error 表示 IV 求解误差，报价为 0 或无效时 IV 和 Greeks 为 0、iv_error 较大，请过滤。"
        en="Historical first-order Greeks — delta, theta, vega, rho, epsilon, lambda — plus implied volatility, sampled intraday by interval (09:30–16:00 New York). They are computed from the option and underlying midpoints with SOFR as the default rate. iv_error is the IV solver error; when the quote is zero or invalid, IV and Greeks are 0 with a large iv_error, so filter those rows."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/history/greeks/first_order`} />
      <ParamTable rows={[
        { name: "root",         type: "string",  required: true,  desc: "Underlying root, e.g. SPY", zh: "标的代码，如 SPY" },
        { name: "expiration",   type: "string",  required: true,  desc: "Exact expiration, YYYYMMDD", zh: "具体到期日，YYYYMMDD" },
        { name: "strike",       type: "string",  required: false, desc: "Strike in dollars, or * for all (default *)", zh: "行权价（美元），* 表示全部" },
        { name: "right",        type: "string",  required: false, desc: "call | put | both (default both)", zh: "call / put / both" },
        { name: "date",         type: "string",  required: false, desc: "Single session, YYYYMMDD", zh: "单个交易日" },
        { name: "start_date / end_date", type: "string", required: false, desc: "Range instead of date, up to 31 days", zh: "日期区间，最多 31 天" },
        { name: "interval",     type: "string",  required: false, desc: "Sampling interval, e.g. 1m, 5m, 1h (default 1s; set it explicitly)", zh: "采样间隔，如 1m、5m、1h（默认 1s，建议显式设置）" },
        { name: "strike_range", type: "integer", required: false, desc: "Limit to N strikes around the money", zh: "只取平值附近 N 个行权价" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/history/greeks/first_order?root=SPY&expiration=20261218&strike=680&right=call&date=20261208&interval=1m"`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response
{
  "endpoint": "/v3/option/history/greeks/first_order",
  "method": "option_history_greeks_first_order",
  "provider": "thetadata",
  "count": 391,
  "data": [
    {
      "symbol": "SPY", "expiration": "2026-12-18", "strike": 680.0, "right": "CALL",
      "timestamp": "2026-12-08T10:00:00-05:00",
      "bid": 43.75, "ask": 46.54,
      "delta": 0.9066, "theta": -0.3547, "vega": 19.9653, "rho": 16.7189, "epsilon": -17.9556, "lambda": 14.5186,
      "implied_vol": 0.2899, "iv_error": 0.0,
      "underlying_timestamp": "2026-12-08T10:00:00-05:00", "underlying_price": 722.87
    }
  ]
}`}
      </pre>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 40px" }}>
        Gamma and other second-/third-order Greeks are not part of the intraday first-order series; use <code>/v3/option/history/greeks/eod</code> for a daily value. Current-session Greeks come from <code>/v3/option/snapshot/greeks/first_order</code>.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>盘中一阶序列不含 gamma 等二阶、三阶 Greeks，需要日度值请用 greeks/eod；当前交易日的 Greeks 用 /v3/option/snapshot/greeks/first_order。</span>
      </p>

      <h2 id="post-v3-option-history-implied-volatility" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/history/greeks/implied_volatility</h2>
      <DocDesc
        zh="历史隐含波动率：分别用 bid、中间价、ask 求出的三档 IV，按 interval 采样。参数与 greeks/first_order 相同。可用 bid/ask IV 的差衡量报价宽度对 IV 的影响。"
        en="Historical implied volatility solved separately from the bid, the midpoint and the ask, sampled by interval. Parameters match greeks/first_order. The gap between bid and ask IV shows how much the quote width moves IV."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/history/greeks/implied_volatility`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/history/greeks/implied_volatility?root=SPY&expiration=20261218&strike=680&right=call&date=20261208&interval=1m"`}
      </pre>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// Response row
{
  "symbol": "SPY", "expiration": "2026-12-18", "strike": 680.0, "right": "CALL",
  "timestamp": "2026-12-08T10:00:00-05:00",
  "bid": 43.75, "bid_implied_vol": 0.1821,
  "midpoint": 45.14, "implied_vol": 0.2899,
  "ask": 46.54, "ask_implied_vol": 0.3503,
  "iv_error": 0.0,
  "underlying_timestamp": "2026-12-08T10:00:00-05:00", "underlying_price": 722.87
}`}
      </pre>

      <h2 id="post-v3-option-history-greeks-eod" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET/POST /v3/option/history/greeks/eod</h2>
      <DocDesc
        zh="日终 Greeks：每个交易日一行，包含当日 OHLC、成交量、收盘 NBBO、IV，以及一阶（delta、theta、vega、rho、epsilon、lambda）、二阶（gamma、vanna、charm、vomma、veta、vera）和三阶（speed、zomma、color、ultima）Greeks，另有 d1、d2、dual_delta、dual_gamma。需要 start_date 和 end_date（最多 31 天）；可用 max_dte、strike_range 缩小整链请求。"
        en="End-of-day Greeks: one row per session with the day's OHLC, volume, closing NBBO and IV, plus first-order (delta, theta, vega, rho, epsilon, lambda), second-order (gamma, vanna, charm, vomma, veta, vera) and third-order (speed, zomma, color, ultima) Greeks, and d1, d2, dual_delta, dual_gamma. start_date and end_date are required (up to 31 days); max_dte and strike_range narrow whole-chain requests."
      />
      <EndpointBadge method="GET/POST" path={`${REST_BASE}/v3/option/history/greeks/eod`} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -H "Authorization: Bearer <TOKEN>" \\
  "${REST_BASE}/v3/option/history/greeks/eod?root=SPY&expiration=20261218&strike=680&right=call&start_date=20261207&end_date=20261208"`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`// Response row
{
  "symbol": "SPY", "expiration": "2026-12-18", "strike": 680.0, "right": "CALL",
  "timestamp": "2026-12-08T15:32:35.005000-05:00",
  "open": 45.4, "high": 46.99, "low": 45.4, "close": 46.99, "volume": 32, "count": 5,
  "bid": 44.24, "bid_size": 4, "ask": 46.96, "ask_size": 11,
  "implied_vol": 0.2308, "iv_error": 0.0,
  "delta": 0.9555, "theta": -0.1991, "vega": 11.2545, "rho": 17.7138, "epsilon": -18.9631, "lambda": 15.1788,
  "gamma": 0.0033, "vanna": -0.6762, "charm": 2.7526, "vomma": 137.9227, "veta": 766.8358, "vera": -13.7283,
  "speed": -0.0002, "zomma": 0.0268, "color": 0.1072, "ultima": -102.5735,
  "d1": 1.7011, "d2": 1.6629, "dual_delta": -0.9508, "dual_gamma": 0.0038,
  "underlying_timestamp": "2026-12-08T17:15:07.016000-05:00", "underlying_price": 724.36
}`}
      </pre>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 48px" }}>
        Shared rules for these history endpoints: <code>expiration</code> must be an exact date; one request covers at most 31 days; history starts on 2016-01-01 (earlier dates are rejected by the data source). Each night from 00:00 to about 01:45 New York time the source resets, and the previous session can return an empty <code>data</code> array during that window; retry after 01:45. Oversized responses return <code>422 native_response_budget_exceeded</code> with no partial rows: narrow <code>strike</code>/<code>strike_range</code>, shorten the dates or use a larger <code>interval</code>. Limits: 3 concurrent historical requests per user; back off on <code>429</code>/<code>502</code> using <code>Retry-After</code>.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>通用规则：expiration 必须是具体日期；单次最多 31 天；历史从 2016-01-01 起（更早日期会被数据源拒绝）。每天美东 00:00 至约 01:45 数据源重置，这段时间查询前一交易日可能返回空 data，请在 01:45 之后重试。响应超限返回 422 native_response_budget_exceeded，不返回部分数据：请缩小行权价范围、缩短日期或加大 interval。限流：每用户 3 个历史并发；遇到 429/502 按 Retry-After 退避。</span>
      </p>

      {/* ── Crypto ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Crypto Data</div>

      <h2 id="get-post-v1beta3-crypto-us-snapshots" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>GET &amp; POST /v1beta3/crypto/us/snapshots</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Comprehensive real-time multi-dimensional snapshot for US crypto pairs (e.g. BTC/USD, ETH/USD). Returns latest trade, latest quote with bid/ask sizes, current minute bar, current daily bar, and previous daily bar. Standard and Premium tiers.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>美国加密货币对（如 BTC/USD、ETH/USD 等）的全维实时行情快照。一次性返回最新逐笔成交（latestTrade）、最新买卖盘口（latestQuote，包含 Bid/Ask/Size）、当前分钟 K 线（minuteBar）、当日日 K 线（dailyBar）与前一日日 K 线（prevDailyBar）。适用于 Standard 及 Premium 套餐。</span>
      </p>
      <EndpointBadge method="GET" path={`${REST_BASE}/v1beta3/crypto/us/snapshots?symbols=BTC/USD`} />
      <ParamTable rows={[
        { name: "symbols", type: "string", required: true, desc: "Comma-separated crypto pairs (e.g. BTC/USD,ETH/USD). Single symbol also accepted via query or body." },
        { name: "loc", type: "string", required: false, desc: "Market location identifier in route (default: us)" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`# GET Example (URL encoded pair)
curl -X GET "${REST_BASE}/v1beta3/crypto/us/snapshots?symbols=BTC%2FUSD" \\
  -H "Authorization: Bearer <TOKEN>"

# POST Example (JSON payload, also supports /v1/crypto/us/snapshots)
curl -X POST ${REST_BASE}/v1beta3/crypto/us/snapshots \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"BTC/USD,ETH/USD"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Response
{
  "snapshots": {
    "BTC/USD": {
      "latestTrade": {
        "t": "2026-09-22T08:30:15.123456Z",
        "p": 63250.5,
        "s": 0.052,
        "tks": "B"
      },
      "latestQuote": {
        "t": "2026-09-22T08:30:15.200000Z",
        "bp": 63250.0,
        "bs": 1.25,
        "ap": 63251.0,
        "as": 0.88
      },
      "minuteBar": {
        "t": "2026-09-22T08:30:00Z",
        "o": 63240.0,
        "h": 63260.0,
        "l": 63238.0,
        "c": 63250.5,
        "v": 2.45,
        "n": 32,
        "vw": 63248.2
      },
      "dailyBar": {
        "t": "2026-09-22T00:00:00Z",
        "o": 62800.0,
        "h": 63500.0,
        "l": 62500.0,
        "c": 63250.5,
        "v": 154.2,
        "n": 2400,
        "vw": 63100.0
      },
      "prevDailyBar": {
        "t": "2026-09-21T00:00:00Z",
        "o": 61900.0,
        "h": 62900.0,
        "l": 61800.0,
        "c": 62800.0,
        "v": 210.5,
        "n": 3100,
        "vw": 62450.0
      }
    }
  }
}`}
      </pre>

      <h2 id="post-v1-crypto-us-latest-orderbooks" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>POST /v1/crypto/us/latest/orderbooks</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Latest L2 order book snapshot for US crypto pairs. Premium tier only.
        Each side of the book is an array of <code>{"{ p: price, s: size }"}</code> objects sorted by price.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>美国加密货币对的最新 L2 订单簿快照。仅限 Premium 套餐。每侧订单簿为按价格排序的 {"{ p: price, s: size }"} 对象数组。</span>
      </p>
      <EndpointBadge method="POST" path={`${REST_BASE}/v1/crypto/us/latest/orderbooks`} />
      <ParamTable rows={[
        { name: "symbols", type: "string", required: true, desc: "Comma-separated crypto pairs (e.g. BTC/USD,ETH/USD)" },
      ]} />
      <pre className="code" style={{ marginBottom: 12 }}>
{`curl -X POST ${REST_BASE}/v1/crypto/us/latest/orderbooks \\
  -H "Authorization: Bearer <TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '{"symbols":"BTC/USD,ETH/USD"}'`}
      </pre>
      <pre className="code" style={{ marginBottom: 48 }}>
{`// Response
{
  "orderbooks": {
    "BTC/USD": {
      "a": [
        { "p": 76692.1,  "s": 0.774207 },
        { "p": 76705.84, "s": 1.5678 }
      ],
      "b": [
        { "p": 76680.0,  "s": 0.5 },
        { "p": 76670.5,  "s": 1.2 }
      ]
    }
  }
}`}
      </pre>

      {/* ── Reference ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Reference</div>

      <h2 id="error-codes" className="display-title" style={{ fontSize: 28, margin: "0 0 12px" }}>Error codes</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>Common HTTP status codes returned by the proxy and when they occur.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>代理返回的常见 HTTP 状态码及其触发场景。</span>
      </p>
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 40 }}>
        <thead><tr><th style={{ width: 80 }}>Status</th><th>Body</th><th>When</th></tr></thead>
        <tbody>
          {[
            ["400", '{"error":"Missing required fields"}', "Required parameter absent or malformed JSON"],
            ["401", '{"error":"invalid_token"}', "Token missing, expired, or not active"],
            ["403", '{"error":"Forbidden"}', "Token valid but tier lacks permission for this endpoint"],
            ["404", '{"error":"Token not found"}', "Admin lookup: user_id not in active token list"],
            ["409", '{"success":false,"message":"..."}', "Duplicate username on registration"],
            ["429", '{"error":"historical_concurrency_limit"}', "More than 3 historical REST requests are in flight for this account"],
            ["429", '{"error":"rate_limit_exceeded"}', "Rate limit reached; back off and retry"],
            ["429", '{"error":"theta_native_queue_timeout"}', "Shared data capacity or queue timeout; retry later with bounded backoff"],
            ["422", '{"error":"native_request_budget_exceeded"}', "Request exceeds endpoint shape/span/size limits; split or correct it"],
            ["501", '{"error":"route_not_migrated"}', "Endpoint is unavailable; do not keep retrying or upgrade to resolve this"],
            ["500", '{"error":"internal_server_error"}', "Internal proxy server error"],
            ["503", '{"error":"service_unavailable"}', "Market data service temporarily unavailable"],
            ["503", '{"error":"Server overloaded, stream priority active."}', "High load; WS streams take priority"],
          ].map(([s, b, w], i) => (
            <tr key={i}>
              <td style={{ fontFamily: "var(--f-mono)", fontSize: 12, fontWeight: 600 }}>{s}</td>
              <td style={{ fontFamily: "var(--f-mono)", fontSize: 11, color: "var(--ink-base)" }}>{b}</td>
              <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>{w}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 id="rate-limits" className="display-title" style={{ fontSize: 28, margin: "0 0 12px" }}>Rate limits</h2>
      <div style={{ background: "var(--bg-soft)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 14px", margin: "0 0 12px", fontSize: 13 }}>
        <strong>HTTP 429 = an enforced runtime limit was reached.</strong> Read the public error code: causes include account limits, shared data capacity and queue timeouts. Honor Retry-After when present; retry at most five times with bounded exponential backoff and jitter. Do not retry an unchanged 400/401/403/422/501 request.
        <br/><span style={{ color: "var(--ink-soft)" }}>收到 HTTP 429 表示触发了运行时限制，原因包括账号限制、共享数据容量或排队超时，并不表示用户一定请求过快。存在 Retry-After 时遵守它；最多五次有上限的指数退避并加入随机抖动。400/401/403/422/501 不应原样重试。</span>
      </div>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        The proxy does not currently enforce the old tier-specific rolling req/min values. Historical REST concurrency is per account and remains held until the response body reaches EOF.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>代理当前不执行旧的套餐级滚动 req/min 数值。历史 REST 并发按账号计算，并持续占用到响应正文读取完毕。</span>
      </p>
      <p>Current REST concurrency, request pacing, WebSocket connection and subject limits are available in <a href="/account">account usage</a>. These limits describe admission, not guaranteed throughput. Start with one sequential request and honor endpoint-specific errors and Retry-After.<br/>REST 并发、请求节奏、WS 连接与主题上限请查看账户页，运行时准入上限不等于吞吐保证。</p>
      <h2 id="concurrency-limits" className="display-title" style={{ fontSize: 28, margin: "0 0 12px" }}>Concurrency limits</h2>
      <p>Subjects count actual deliveries. <code>AAPL trades</code> plus <code>AAPL quotes</code> counts as two subjects; the same subject on two connections also counts twice. Keep a small number of upstream sockets and redistribute locally when serving multiple local consumers.<br/>主题按实际投递计数；同一主题在多个连接订阅会重复计数。多个本地进程可通过少量上游连接和本地转发共享数据。</p>
      <pre className="code" style={{ marginBottom: 40 }}>
{`// 429 response body (JSON) — historical REST concurrency
{
  "error": "historical_concurrency_limit",
  "message": "Per-user historical concurrency limit exceeded"
}

// 503 response body (JSON) — backpressure under load
{
  "error": "Server overloaded, stream priority active. Retry later."
}
// With headers: Retry-After: 5, X-Load: high | critical, X-Priority: stream`}
      </pre>

    </DocContent>
  );
}

const WS_FOCUS_BOUNDARIES = [
  ["subscribe", "subscriptions"],
  ["reconnect", "guide"],
];

function WsUsageBody({ focus, articleId }) {
  const lang = useCurrentLanguage();
  const isZh = lang === "zh";
  const H3 = ({ children }) => (
    <h3 style={{ fontFamily: "var(--f-sans)", fontWeight: 500, fontSize: 13, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--ink-muted)", margin: "32px 0 12px" }}>{children}</h3>
  );
  return (
    <DocContent articleId={articleId} focus={focus} defaultSection="guide" boundaries={WS_FOCUS_BOUNDARIES} style={{ maxWidth: 760 }}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>{isZh ? "实时数据流" : "Realtime"}</div>
      <h2 id="endpoint" className="display-title" style={{ fontSize: 38, margin: "0 0 8px" }}>{isZh ? "WebSocket 连接与实时数据流" : "WebSocket connection"}</h2>
      <DocDesc
        zh="每个数据通道都有独立 URL。连接后立即发送 auth，收到认证成功后再 subscribe。所有通道的行情均为二进制 WebSocket 帧内的原始 JSON。JSON 控制消息得到 JSON 确认；MessagePack 控制消息仅使控制确认采用 MessagePack，不改变行情格式。"
        en="Each channel has a dedicated path. Send auth immediately after connecting, then subscribe after authentication succeeds. All market payloads are original JSON in binary WebSocket frames. JSON controls receive JSON acknowledgements; MessagePack controls receive MessagePack control acknowledgements only."
      />

      <table className="tbl card" style={{ marginBottom: 28, overflow: "hidden" }}>
        <thead><tr><th>Channel</th><th>Path</th><th>Format</th>{["free", "basic", "value", "standard", "premium"].map(name => <th key={name}>{PRODUCT_CATALOG.plan_details[name]?.name || "Free"}</th>)}</tr></thead>
        <tbody>{[
          ["stocks", "/stream", "JSON data"], ["options", "/stream/options", "JSON data"],
          ["boats", "/stream/boats", "JSON data"], ["overnight", "/stream/overnight", "JSON data"],
          ["crypto", "/stream/crypto", "JSON"], ["news", "/stream/news", "JSON"],
          ["theta-options", "/stream/theta-options", "JSON data", ["standard", "premium"]],
        ].map(([channel, path, format, plans]) => <tr key={channel}>
          <td>{channel}</td><td><code>{path}</code></td><td>{format}</td>
          {["free", "basic", "value", "standard", "premium"].map(name => <td key={name}>{(plans ? plans.includes(name) : PRODUCT_CATALOG.tiers[name].permissions.ws[channel]) ? "✓" : "—"}</td>)}
        </tr>)}</tbody>
      </table>

      {/* ── Connecting ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Connecting</div>
      <h2 id="auth-message" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Connect, authenticate, subscribe / 连接、认证、订阅</h2>
      <DocDesc
        zh="建立 WebSocket 连接后，客户端首先发送一条包含 Token 的 auth 认证动作。鉴权在消息体中完成，无需 HTTP 请求头。"
        en="After opening the WebSocket, send an auth action. Authentication happens in the message body — no HTTP headers are needed."
      />
      <pre className="code" style={{ marginBottom: 12 }}>
{`{"action": "auth", "token": "<TOKEN>"}
{"action": "subscribe", "trades": ["AAPL"], "quotes": ["AAPL"]}`}
      </pre>
      <pre className="code" style={{ marginBottom: 12 }}>
{`import asyncio, websockets, json

async def stream_stocks(token):
    uri = "${WS_BASE}/stream"        # stocks channel
    async with websockets.connect(uri) as ws:

        # 1. Authenticate
        await ws.send(json.dumps({"action": "auth", "token": token}))
        auth_resp = json.loads(await ws.recv())
        # auth_resp → [{"T": "success", "msg": "authenticated"}]

        # 2. Subscribe
        await ws.send(json.dumps({
            "action": "subscribe",
            "trades": ["AAPL", "TSLA", "NVDA"],
            "quotes": ["AAPL"]
        }))

        # 3. Receive
        async for raw in ws:
            msgs = json.loads(raw)   # list of message dicts
            for msg in msgs:
                print(msg)

asyncio.run(stream_stocks("YOUR_TOKEN"))`}
      </pre>
      <pre className="code" style={{ marginBottom: 28 }}>
{`# For crypto/news channels — the same JSON pattern
uri = "${WS_BASE}/stream/news"
await ws.send(json.dumps({"action": "auth", "token": token}))
auth_resp = json.loads(await ws.recv())   # JSON response

await ws.send(json.dumps({
    "action": "subscribe",
    "news": ["AAPL", "*"]    # "*" subscribes to all symbols
}))`}
      </pre>

      <h2 id="heartbeat" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Heartbeat</h2>
      <DocDesc
        zh="服务端会自动向客户端发送 WebSocket Ping 帧进行链路活性探测。绝大部分主流客户端库会自动响应 Pong 帧。若客户端不支持自动响应，请在收到 Ping 帧后调用 pong() 以保持长连接。发送队列受帧数和字节预算约束，有限恢复仍无法消化积压时会以 1013 断开。当前账户限制见 account usage。"
        en="The server sends WebSocket ping frames automatically. Most client libraries respond to pings automatically. If your client does not, call pong() on receipt to stay connected. Outbound queues have frame and byte budgets. Terminal overflow after bounded recovery closes the connection with code 1013. Check account usage for current limits."
      />

      {/* ── Channels ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Channels</div>

      <h2 id="stocks" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "美股实时行情流 (stocks)" : "stocks"}</h2>
      <DocDesc
        zh="美股实时行情流支持 trades 逐笔成交与 quotes 买卖盘，数据源取决于账户权限（Free 为 IEX）。普通账户需列出具体代码；股票通配符需要单独的服务权限。分钟 K 线请使用 REST 历史接口。"
        en="Live US equity trades and quotes; the feed depends on account entitlement (Free uses IEX). Ordinary accounts must list explicit symbols; stock wildcards require a separate service grant. Use REST history for minute bars; bars subscriptions are not supported here."
      />
      <H3>Subject limit</H3>
      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: "0 0 12px" }}>Current per-connection subject limits are shown in account usage. A ticker subscribed under both <code>trades</code> and <code>quotes</code> consumes two subjects.</p>

      <h2 id="options" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "期权实时行情流 (options)" : "options"}</h2>
      <DocDesc
        zh="OPRA 官方期权行情实时流：在 trades 和 quotes 列表中传入标准 OCC 期权代码进行订阅。除 Basic 套餐外均可使用。支持 SPX/SPXW、VIX/VIXW、DJX、XSP 等主流指数期权。行情以二进制 WebSocket 帧内的原始 JSON 通过 /stream/options 推送。"
        en="Live OPRA options feed. Subscribe using OCC symbols in the trades and quotes lists. All tiers except Basic. Index options are supported for SPX/SPXW, VIX/VIXW, DJX and XSP families."
      />

      <h2 id="theta-options" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "期权实时行情流二 (theta-options)" : "theta-options"}</h2>
      <DocDesc
        zh="第二条期权实时流，来自另一家 OPRA 数据源，与 /stream/options 相互独立，可以同时连接用来交叉核对或备援。在 quotes 和 trades 中传入 OCC 合约代码（如 SPY261218C00680000），不支持股票代码、通配符和 OI。Standard、Premium 可用；每个连接最多 100 个订阅（Premium 500），同一合约的 quotes 和 trades 各算一个。字段名与 REST /v3/option/snapshot/* 一致，时间戳为美东时间。"
        en="A second live options feed from an independent OPRA source, separate from /stream/options, so you can connect to both to cross-check or fail over. Subscribe OCC contract symbols (e.g. SPY261218C00680000) in quotes and trades; stock symbols, wildcards and open interest are not supported. Standard and Premium; up to 100 subjects per connection (Premium 500), where quotes and trades on one contract count as two. Field names match REST /v3/option/snapshot/*, and timestamps are New York time."
      />
      <pre className="code" style={{ marginBottom: 12 }}>
{`ws = await websockets.connect("${WS_BASE}/stream/theta-options")
await ws.send(json.dumps({"action": "auth", "key": TOKEN, "secret": TOKEN}))
await ws.send(json.dumps({
    "action": "subscribe",
    "quotes": ["SPY261218C00680000"],
    "trades": ["SPY261218C00680000"]
}))
# -> {"T":"subscription","mode":"theta-options","subjects":[...]}`}
      </pre>
      <pre className="code" style={{ marginBottom: 24 }}>
{`// Quote
{"T":"q","S":"SPY261218C00680000","timestamp":"2026-12-10T15:59:02.272-05:00",
 "bid":25.09,"bid_size":33,"bid_exchange":5,"bid_condition":50,
 "ask":26.29,"ask_size":317,"ask_exchange":5,"ask_condition":50,"received_at_ns":1796938742301000000}
// Trade
{"T":"t","S":"SPY261218C00680000","timestamp":"2026-12-10T15:59:02.272-05:00",
 "price":23.51,"size":1,"exchange":0,"condition":18,"sequence":-129254053,"received_at_ns":1796938742301000000}`}
      </pre>

      <h2 id="crypto" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "加密货币实时流 (crypto)" : "crypto"}</h2>
      <DocDesc
        zh="美国主流加密货币实时订单簿与逐笔成交：在 orderbooks 和 trades 列表中传入 BTC/USD、ETH/USD 等交易对。消息为标准 JSON 格式。除 Basic 外所有套餐可用。"
        en="Live US crypto orderbooks and trades. Subscribe using orderbooks and/or trades lists with pairs like BTC/USD. Messages are plain JSON (not msgpack). All tiers except Basic."
      />
      <pre className="code" style={{ marginBottom: 24 }}>
{`await ws.send(json.dumps({
    "action": "subscribe",
    "orderbooks": ["BTC/USD", "ETH/USD"],
    "trades":     ["BTC/USD"]
}))`}
      </pre>

      <h2 id="news" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "实时新闻快讯流 (news)" : "news"}</h2>
      <DocDesc
        zh="实时金融新闻与快讯流：传入目标 ticker 列表或 * 订阅全量新闻。消息为标准 JSON 格式。历史新闻 REST /v1/history/news 仅限 Premium。"
        en="Realtime market news events. Subscribe with a news list of tickers or * for all. Messages are plain JSON. All tiers except Basic. Historical news via REST /v1/history/news requires Premium."
      />

      <h2 id="overnight" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "美股夜盘交易流 (overnight)" : "overnight"}</h2>
      <DocDesc
        zh="美股夜盘交易时段数据：订阅格式与股票流一致（包含 trades 与 quotes）。除 Basic 外所有套餐可用。"
        en="Extended-hours equity data. Same subscribe format as stocks (trades + quotes). All tiers except Basic."
      />

      {/* ── Messages ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Messages</div>

      <h2 id="subscribe" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "订阅与退订 (Subscribe / Unsubscribe)" : "Subscribe / Unsubscribe"}</h2>
      <DocDesc
        zh="subscribe 替换当前连接的完整订阅集合，每次都需发送希望保留的所有标的。unsubscribe 清除全部订阅，不发送确认；要移除部分标的，请重新 subscribe 剩余集合。"
        en="Each subscribe replaces the full subscription set on this connection. Include every symbol you want to retain. Unsubscribe clears all subscriptions without an acknowledgement; to remove only some symbols, subscribe again with the remaining full set."
      />
      <pre className="code" style={{ marginBottom: 24 }}>
{`// Subscribe
{ "action": "subscribe",   "trades": ["AAPL"], "quotes": ["AAPL", "TSLA"] }

// Unsubscribe
{ "action": "unsubscribe" }

// Subscribe confirmation: mode and admitted subjects
[{ "T": "subscription", "mode": "stocks", "subjects": ["market.alpaca.stock.trades.AAPL", "market.alpaca.stock.quotes.AAPL", "market.alpaca.stock.quotes.TSLA"] }]`}
      </pre>

      <h2 id="unsubscribe" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>{isZh ? "退订 (Unsubscribe)" : "Unsubscribe"}</h2>
      <DocDesc zh="发送 unsubscribe 清除当前连接的全部订阅。此动作不发送确认。" en="Send unsubscribe to clear all subscriptions on this connection. This action does not send an acknowledgement." />
      <pre className="code">{`{ "action": "unsubscribe" }`}</pre>

      <h2 id="trade" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Trade</h2>
      <pre className="code" style={{ marginBottom: 24 }}>
{`{
  "T": "t",                         // message type: trade
  "S": "AAPL",                      // symbol
  "p": 214.37,                      // price
  "s": 100,                         // size (shares)
  "t": "2026-05-22T14:08:12.482Z",  // timestamp
  "x": "NASDAQ",                    // exchange
  "c": ["@", "T"],                  // trade conditions
  "z": "C"                          // tape
}`}
      </pre>

      <h2 id="quote" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Quote</h2>
      <pre className="code" style={{ marginBottom: 24 }}>
{`{
  "T":  "q",                         // message type: quote
  "S":  "AAPL",
  "ax": "NASDAQ", "ap": 214.40, "as": 200,   // ask exchange, price, size
  "bx": "NYSE",   "bp": 214.35, "bs": 500,   // bid exchange, price, size
  "t":  "2026-05-22T14:08:12.522Z",
  "c":  ["R"],                       // quote conditions
  "z":  "C"
}`}
      </pre>

      <h2 id="bar" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Bar</h2>
      <p>Live minute bars for US stocks. On the stocks channel (<code>/stream</code>), subscribe with <code>{"{"}"action":"subscribe","bars":["SPY","AAPL"]{"}"}</code>; the acknowledgement lists <code>market.alpaca.stock.bars.&lt;SYMBOL&gt;</code> subjects. One connection accepts at most 500 subjects; shard larger universes across connections. Each bar arrives after its minute closes.<br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>美股实时分钟 K 线：在股票频道（/stream）用 bars 字段订阅，确认消息会列出 market.alpaca.stock.bars.&lt;代码&gt;。单个连接最多 500 个订阅对象，更大的股票池请拆分到多个连接。每根 bar 在该分钟结束后推送。</span></p>
      <pre className="code" style={{ marginBottom: 48 }}>
{`{
  "T":  "b",                         // message type: bar (minute)
  "S":  "AAPL",
  "o":  214.20,  "h": 214.50,  "l": 214.10,  "c": 214.37,
  "v":  128400,                      // volume
  "vw": 214.33,                      // VWAP
  "n":  843,                         // trade count
  "t":  "2026-05-22T14:08:00Z"       // bar open time
}`}
      </pre>

      {/* ── Operations ── */}
      <div className="eyebrow" style={{ marginBottom: 10 }}>Operations</div>

      <h2 id="reconnect" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Reconnect</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Handle reconnects with backoff.
        The server may close the connection on overload (<code>code 1013</code>) or policy violation (<code>code 1008</code>).
        Implement exponential backoff. Subscriptions are not persisted — re-auth and re-subscribe after every reconnect.
      </p>
      <pre className="code" style={{ marginBottom: 28 }}>
{`import asyncio, websockets, json

async def with_reconnect(token, uri, handler, backoff=1):
    while True:
        try:
            async with websockets.connect(uri) as ws:
                await ws.send(json.dumps({"action": "auth", "token": token}))
                await ws.recv()                          # auth response
                await ws.send(json.dumps({               # re-subscribe
                    "action": "subscribe",
                    "trades": ["AAPL", "TSLA"]
                }))
                await handler(ws)
        except (websockets.ConnectionClosed, OSError):
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 60)`}
      </pre>

      <h2 id="backpressure" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Backpressure</h2>
      <p style={{ fontSize: 15, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Outbound queues enforce frame and byte budgets with bounded recovery. Terminal overflow disconnects with code 1013. Use backoff, authenticate again and restore your full subscription set. Reconcile gaps using authorized historical endpoints; a reconnect does not replay missed market data.
      </p>
      <p style={{ fontSize: 13, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        Best practice: process each message quickly (or offload to a queue) rather than doing heavy work inside the receive loop.
      </p>

      <h2 id="performance" className="display-title" style={{ fontSize: 28, margin: "0 0 8px" }}>Performance tips</h2>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Latency depends on the data tier, response size, network and current load. Measure your workload and inspect cache metadata; these suggestions are not a latency SLA.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>延迟取决于数据层级、响应大小、网络和当前负载。请实测业务请求并查看缓存元数据；以下建议不构成延迟 SLA。</span>
      </p>

      <h3 style={{ fontSize: 18, margin: "0 0 8px", color: "var(--ink)" }}>Use GET for cacheable endpoints</h3>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Where an endpoint supports both methods, prefer GET for idempotent history reads. Repeated requests can be served by the proxy's hot or archive cache; inspect <code>X-Cache</code> and <code>X-Cache-Tier</code> instead of assuming a specific edge provider.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>对同时支持 GET 与 POST 的端点，幂等历史查询优先使用 GET。重复请求可能命中热缓存或归档缓存，请查看 X-Cache / X-Cache-Tier，不要依赖特定边缘供应商。</span>
      </p>
      <pre className="code" style={{ marginBottom: 12 }}>
{`# POST — JSON body
curl -X POST https://api.leandata.uk/v1/history/bars \\
  -d '{"token":"TOKEN","symbol":"AAPL","start":"2025-01-01","end":"2025-12-31","timeframe":"1Day"}'

# GET — cache-friendly for idempotent reads
curl "https://api.leandata.uk/v1/history/bars?token=TOKEN&symbol=AAPL&start=2025-01-01&end=2025-12-31&timeframe=1Day"

# Check cache status in response headers:
# X-Cache: HIT      → served from in-memory hot cache
# X-Cache: DISK_HIT → served from fast SSD archive
# X-Cache: MISS     → fetched from upstream and cached for next request`}
      </pre>

      <h3 style={{ fontSize: 18, margin: "0 0 8px", color: "var(--ink)" }}>Reuse connections</h3>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        New HTTPS connections require TCP and TLS handshakes. Use a persistent session (HTTP/2 or keep-alive) to amortize this across all requests.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>新 HTTPS 连接需要 TCP 与 TLS 握手。使用持久连接（HTTP/2 或 keep-alive）可将此开销分摊到所有请求。</span>
      </p>
      <pre className="code" style={{ marginBottom: 12 }}>
{`# Python — use requests.Session for connection reuse
import requests

session = requests.Session()
session.headers["Authorization"] = "Bearer TOKEN"

# First request establishes the connection
r1 = session.get("https://api.leandata.uk/v1/history/bars",
                  params={"symbol": "AAPL", "start": "2025-01-01",
                          "end": "2025-12-31", "timeframe": "1Day"})

# Subsequent requests can reuse the connection
r2 = session.get("https://api.leandata.uk/v1/history/bars",
                  params={"symbol": "MSFT", "start": "2025-01-01",
                          "end": "2025-12-31", "timeframe": "1Day"})

# JavaScript — fetch() reuses connections by default
// Node.js: use undici or node-fetch with keepAlive agent
import { Agent } from 'undici'
const agent = new Agent({ keepAliveTimeout: 30000 })`}
      </pre>

      <h3 style={{ fontSize: 18, margin: "0 0 8px", color: "var(--ink)" }}>Choose the right endpoint</h3>
      <p style={{ fontSize: 14, color: "var(--ink-muted)", margin: "0 0 12px" }}>
        Two REST base URLs are available. Use the one that fits your query type.
        <br/><span style={{ color: "var(--ink-soft)", fontSize: 13 }}>提供两个 REST 基础 URL，根据查询类型选择合适的。</span>
      </p>
      <table className="tbl card" style={{ overflow: "hidden", marginBottom: 12 }}>
        <thead>
          <tr><th>Base URL</th><th>Best for</th><th>Edge cache TTL</th></tr>
        </thead>
        <tbody>
          <tr>
            <td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>api.leandata.uk</td>
            <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>Historical bars, EOD, contracts, news</td>
            <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>7 days</td>
          </tr>
          <tr>
            <td style={{ fontFamily: "var(--f-mono)", fontSize: 12 }}>rt-api.leandata.uk</td>
            <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>Snapshots, crypto orderbooks, real-time quotes</td>
            <td style={{ fontSize: 12, color: "var(--ink-muted)" }}>60 seconds</td>
          </tr>
        </tbody>
      </table>
      <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "0 0 40px" }}>
        Both endpoints return identical data and accept the same authentication. The difference is caching duration and upstream routing.
      </p>
    </DocContent>
  );
}

window.DocsSite = DocsSite;
export { DocsSite };
