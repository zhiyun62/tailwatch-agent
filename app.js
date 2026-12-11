"use strict";
/* TailWatch Agent — on-device scoring agent for Solana long-tail tokens.
   Market data: CoinGecko public API. Wallet data: Solana mainnet-beta RPC.
   No secrets in code; an optional user-supplied CoinGecko demo key is kept
   only in this browser's localStorage. */

const CG_BASE = "https://api.coingecko.com/api/v3";
const SOLANA_RPC = "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const CACHE_KEY = "tailwatch_cache_v1";
const API_KEY_STORAGE = "tailwatch_cg_demo_key";
const CACHE_TTL_MS = 5 * 60 * 1000;

const KNOWN_MINTS = {
  "So11111111111111111111111111111111111111112": "Wrapped SOL (wSOL)",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": "USD Coin (USDC)",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB": "Tether (USDT)",
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN": "Jupiter (JUP)",
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263": "Bonk (BONK)",
  "HZ1JovNiVvGrGNiiYvEryEVgZ58xaU3RKwX8eACQBCt3": "Pyth Network (PYTH)",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": "Raydium (RAY)",
  "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE": "Orca (ORCA)"
};

const state = { tokens: [], source: "loading", updatedAt: null, wallet: null };
const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtUsd(n) {
  if (n == null || !isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(2);
}
function fmtPrice(n) {
  if (n == null || !isFinite(n)) return "—";
  if (n >= 1) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (n >= 0.01) return "$" + n.toFixed(4);
  return "$" + n.toPrecision(3);
}
function fmtPct(n) {
  if (n == null || !isFinite(n)) return "—";
  return (n >= 0 ? "+" : "") + n.toFixed(1) + "%";
}
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

/* ---------- Scoring model ---------- */
function sparkVolatility(prices) {
  if (!prices || prices.length < 3) return 0.5;
  const rets = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0) rets.push(Math.abs(Math.log(prices[i] / prices[i - 1])));
  }
  if (!rets.length) return 0.5;
  return clamp(rets.reduce((a, b) => a + b, 0) / rets.length / 0.08, 0, 1);
}
function scoreToken(t) {
  const change = t.price_change_percentage_24h || 0;
  const momentum = 50 + 50 * Math.tanh(change / 18);                    // 35%
  const turnover = t.market_cap > 0 ? (t.total_volume || 0) / t.market_cap : 0;
  const liquidity = clamp(Math.log10(turnover * 1000 + 1) / Math.log10(351) * 100, 0, 100); // 35%
  const size = clamp((Math.log10(Math.max(t.market_cap || 1, 1)) - 5) / 5 * 100, 0, 100);   // 20%
  const stability = (1 - sparkVolatility(t.sparkline_in_7d && t.sparkline_in_7d.price)) * 100; // 10%
  const score = Math.round(0.35 * momentum + 0.35 * liquidity + 0.20 * size + 0.10 * stability);
  const risk = Math.round(clamp(
    45 * (1 - size / 100) + 30 * sparkVolatility(t.sparkline_in_7d && t.sparkline_in_7d.price)
    + 25 * clamp(Math.abs(change) / 40, 0, 1), 0, 100));
  let signal = "Avoid", cls = "signal-avoid";
  if (score >= 68 && risk < 55) { signal = "Strong"; cls = "signal-strong"; }
  else if (score >= 55) { signal = "Watch"; cls = "signal-watch"; }
  else if (score >= 42) { signal = "Caution"; cls = "signal-caution"; }
  return { score, risk, signal, cls, turnover, momentum, liquidity, size, stability };
}
function enrich(tokens) {
  return tokens.map((t) => Object.assign({}, t, { agent: scoreToken(t) }));
}
function buildAlerts(tokens) {
  const alerts = [];
  for (const t of tokens) {
    const ch = t.price_change_percentage_24h || 0;
    if (Math.abs(ch) >= 15) {
      alerts.push({ dir: ch >= 0 ? "up" : "down",
        text: `<b>${esc(t.name)} (${esc((t.symbol || "").toUpperCase())})</b> moved <b>${fmtPct(ch)}</b> in 24h to ${fmtPrice(t.current_price)} — agent score ${t.agent.score}/100.`,
        weight: Math.abs(ch) });
    }
    if (t.agent.turnover >= 0.35 && t.market_cap > 0) {
      alerts.push({ dir: "up",
        text: `<b>${esc(t.name)}</b> turnover spike: 24h volume is <b>${Math.round(t.agent.turnover * 100)}%</b> of its ${fmtUsd(t.market_cap)} market cap.`,
        weight: t.agent.turnover * 40 });
    }
    const p = t.sparkline_in_7d && t.sparkline_in_7d.price;
    if (p && p.length > 24) {
      const first = p[0], mid = p[Math.floor(p.length / 2)], last = p[p.length - 1];
      if (first > 0 && mid > 0 && (mid / first - 1) * (last / mid - 1) < -0.04) {
        alerts.push({ dir: last >= mid ? "up" : "down",
          text: `<b>${esc(t.name)}</b> 7-day trend reversal detected on the sparkline (was ${mid >= first ? "rising" : "falling"}, now ${last >= mid ? "rising" : "falling"}).`,
          weight: 12 });
      }
    }
  }
  return alerts.sort((a, b) => b.weight - a.weight).slice(0, 8);
}

/* ---------- Demo fallback data (clearly labelled in the UI) ---------- */
function demoSpark(seed, drift) {
  const out = []; let v = 100;
  for (let i = 0; i < 56; i++) {
    v *= 1 + drift + Math.sin(seed * 7 + i * 1.7) * 0.018 + Math.cos(seed + i * 0.6) * 0.01;
    out.push(v);
  }
  return out;
}
function demoTokens() {
  const rows = [
    ["solana", "Solana", "sol", 172.4, 3.2, 8.9e10, 3.4e9],
    ["jupiter-exchange-solana", "Jupiter", "jup", 0.82, 6.8, 2.6e9, 1.9e8],
    ["pyth-network", "Pyth Network", "pyth", 0.21, -2.4, 1.1e9, 6.2e7],
    ["bonk", "Bonk", "bonk", 0.000031, 18.6, 2.3e9, 4.1e8],
    ["raydium", "Raydium", "ray", 4.62, 9.1, 1.2e9, 9.8e7],
    ["orca", "Orca", "orca", 3.85, -5.7, 4.4e8, 2.1e7],
    ["jito-governance-token", "Jito", "jto", 2.94, 1.8, 9.1e8, 4.6e7],
    ["drift-protocol", "Drift Protocol", "drift", 0.61, -11.3, 2.2e8, 1.8e7],
    ["render-token", "Render", "render", 7.12, 4.4, 3.7e9, 1.4e8],
    ["helium", "Helium", "hnt", 6.03, -1.2, 1.1e9, 2.9e7],
    ["dogwifcoin", "dogwifhat", "wif", 1.94, 22.4, 1.9e9, 5.2e8],
    ["popcat", "Popcat", "popcat", 0.88, -16.9, 8.6e8, 1.6e8]
  ];
  return rows.map((r, i) => ({
    id: r[0], name: r[1], symbol: r[2], current_price: r[3],
    price_change_percentage_24h: r[4], market_cap: r[5], total_volume: r[6],
    market_cap_rank: i + 1, image: "",
    sparkline_in_7d: { price: demoSpark(i + 1, r[4] / 4000) }
  }));
}

/* ---------- CoinGecko fetch with cache + graceful degradation ---------- */
async function fetchMarket(force) {
  const badge = $("dataBadge");
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
      if (cached && Date.now() - cached.ts < CACHE_TTL_MS && cached.data.length) {
        setMarket(cached.data, "cache", cached.ts);
        return;
      }
    } catch (e) { /* cache unreadable — fetch fresh */ }
  }
  badge.textContent = "Fetching CoinGecko…"; badge.className = "badge badge-warn";
  const params = new URLSearchParams({
    vs_currency: "usd", category: "solana-ecosystem", order: "market_cap_desc",
    per_page: "50", page: "1", sparkline: "true", price_change_percentage: "24h"
  });
  const headers = { accept: "application/json" };
  const key = (localStorage.getItem(API_KEY_STORAGE) || "").trim();
  if (key) headers["x-cg-demo-api-key"] = key;
  try {
    const res = await fetch(CG_BASE + "/coins/markets?" + params.toString(), { headers });
    if (res.status === 429) throw new Error("rate-limited (HTTP 429)");
    if (!res.ok) throw new Error("CoinGecko HTTP " + res.status);
    const data = await res.json();
    if (!Array.isArray(data) || !data.length) throw new Error("empty response");
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data })); } catch (e) { /* quota */ }
    setMarket(data, "live", Date.now());
  } catch (err) {
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch (e) { /* ignore */ }
    if (cached && cached.data && cached.data.length) {
      setMarket(cached.data, "stale-cache", cached.ts, err.message);
    } else {
      setMarket(demoTokens(), "demo", Date.now(), err.message);
    }
  }
}
function setMarket(raw, source, ts, errMsg) {
  state.tokens = enrich(raw);
  state.source = source;
  state.updatedAt = ts;
  const badge = $("dataBadge");
  if (source === "live") { badge.textContent = "● Live · CoinGecko"; badge.className = "badge badge-live"; }
  else if (source === "cache") { badge.textContent = "● Cached · CoinGecko (<5 min)"; badge.className = "badge badge-live"; }
  else if (source === "stale-cache") { badge.textContent = "◐ Stale cache — API unreachable"; badge.className = "badge badge-warn"; }
  else { badge.textContent = "◐ DEMO DATA — API unreachable"; badge.className = "badge badge-demo"; }
  $("marketNote").textContent =
    source === "demo"
      ? "⚠ Demo data shown because the CoinGecko request failed (" + (errMsg || "network error") + "). Add a free CoinGecko demo API key below or press Refresh to retry live data."
      : source === "stale-cache"
        ? "⚠ Live request failed (" + (errMsg || "network error") + "); showing the last cached CoinGecko response from " + new Date(ts).toLocaleTimeString() + "."
        : "Source: CoinGecko /coins/markets (category=solana-ecosystem), cached locally for 5 minutes.";
  renderStats(); renderTable(); renderAlerts();
}

/* ---------- Rendering ---------- */
function sparklineSvg(prices) {
  if (!prices || prices.length < 2) return "<span class='fineprint'>—</span>";
  const w = 110, h = 34, min = Math.min(...prices), max = Math.max(...prices), span = (max - min) || 1;
  const pts = prices.map((p, i) =>
    (i / (prices.length - 1) * w).toFixed(1) + "," + (h - 3 - (p - min) / span * (h - 6)).toFixed(1)).join(" ");
  const up = prices[prices.length - 1] >= prices[0];
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
    <polyline points="${pts}" fill="none" stroke="${up ? "#14f195" : "#fb7185"}" stroke-width="2" stroke-linejoin="round"/></svg>`;
}
function renderStats() {
  const t = state.tokens;
  $("statCount").textContent = t.length || "—";
  $("statMcap").textContent = fmtUsd(t.reduce((a, x) => a + (x.market_cap || 0), 0));
  $("statVol").textContent = fmtUsd(t.reduce((a, x) => a + (x.total_volume || 0), 0));
  const med = median(t.map((x) => x.price_change_percentage_24h).filter((x) => x != null));
  const medEl = $("statMedian");
  medEl.textContent = fmtPct(med);
  medEl.className = med >= 0 ? "up" : "down";
  $("statAlerts").textContent = buildAlerts(t).length;
  $("statUpdated").textContent = state.updatedAt ? new Date(state.updatedAt).toLocaleTimeString() : "—";
}
function renderTable() {
  const q = ($("searchInput").value || "").trim().toLowerCase();
  const sort = $("sortSelect").value;
  let rows = state.tokens.filter((t) =>
    !q || t.name.toLowerCase().includes(q) || (t.symbol || "").toLowerCase().includes(q));
  const by = {
    score: (a, b) => b.agent.score - a.agent.score,
    mcap: (a, b) => (b.market_cap || 0) - (a.market_cap || 0),
    change: (a, b) => (b.price_change_percentage_24h || 0) - (a.price_change_percentage_24h || 0),
    volume: (a, b) => (b.total_volume || 0) - (a.total_volume || 0),
    risk: (a, b) => b.agent.risk - a.agent.risk
  };
  rows = rows.sort(by[sort] || by.score).slice(0, 30);
  $("tokenRows").innerHTML = rows.length ? rows.map((t, i) => {
    const ch = t.price_change_percentage_24h;
    const scoreCls = t.agent.score >= 65 ? "score-hi" : t.agent.score >= 48 ? "score-mid" : "score-lo";
    return `<tr>
      <td>${t.market_cap_rank || i + 1}</td>
      <td><div class="token-cell">${t.image ? `<img src="${esc(t.image)}" alt="" loading="lazy">` : ""}
        <span>${esc(t.name)}<span class="sym">${esc(t.symbol || "")}</span></span></div></td>
      <td class="num">${fmtPrice(t.current_price)}</td>
      <td class="num ${ch >= 0 ? "up" : "down"}">${fmtPct(ch)}</td>
      <td class="num">${fmtUsd(t.market_cap)}</td>
      <td class="num">${fmtUsd(t.total_volume)}</td>
      <td>${sparklineSvg(t.sparkline_in_7d && t.sparkline_in_7d.price)}</td>
      <td class="num"><span class="score ${scoreCls}" title="Momentum ${Math.round(t.agent.momentum)} · Liquidity ${Math.round(t.agent.liquidity)} · Size ${Math.round(t.agent.size)} · Stability ${Math.round(t.agent.stability)} · Risk ${t.agent.risk}">${t.agent.score}</span></td>
      <td><span class="signal ${t.agent.cls}">${t.agent.signal}</span></td>
    </tr>`;
  }).join("") : `<tr><td colspan="9" class="empty">No tokens match “${esc(q)}”.</td></tr>`;
}
function renderAlerts() {
  const alerts = buildAlerts(state.tokens);
  $("alertMeta").textContent = alerts.length + " active · " +
    (state.source === "demo" ? "demo data" : "CoinGecko");
  $("alertList").innerHTML = alerts.length
    ? alerts.map((a) => `<li class="${a.dir}">${a.text}<span class="when">detected ${new Date().toLocaleTimeString()} · heuristic alert</span></li>`).join("")
    : `<li class="up">No anomalies right now — the long tail is quiet. The agent keeps watching.<span class="when">scan complete</span></li>`;
}

/* ---------- Agent chat (deterministic, on-device) ---------- */
function addMsg(text, who) {
  const div = document.createElement("div");
  div.className = "msg " + (who === "user" ? "msg-user" : "msg-agent");
  div.innerHTML = text;
  const log = $("chatLog");
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}
function topBy(fn, n) { return [...state.tokens].sort(fn).slice(0, n || 3); }
function tokenLine(t) {
  return `<b>${esc(t.name)} (${esc((t.symbol || "").toUpperCase())})</b> ${fmtPrice(t.current_price)}, ${fmtPct(t.price_change_percentage_24h)} 24h, score ${t.agent.score}/100 (${t.agent.signal}), risk ${t.agent.risk}/100`;
}
function agentBrief() {
  const t = state.tokens;
  if (!t.length) return "Market data is still loading — give me a second and ask again.";
  const gainers = topBy((a, b) => (b.price_change_percentage_24h || 0) - (a.price_change_percentage_24h || 0));
  const losers = topBy((a, b) => (a.price_change_percentage_24h || 0) - (b.price_change_percentage_24h || 0));
  const best = topBy((a, b) => b.agent.score - a.agent.score);
  const alerts = buildAlerts(t);
  const med = median(t.map((x) => x.price_change_percentage_24h).filter((x) => x != null));
  const mood = med >= 2 ? "risk-on 🟢" : med <= -2 ? "risk-off 🔴" : "mixed / sideways 🟡";
  return `📋 <b>Long-tail brief</b> (${state.source === "demo" ? "demo data" : "CoinGecko"}, ${t.length} Solana-ecosystem tokens)\n` +
    `Market mood: <b>${mood}</b> — median 24h move ${fmtPct(med)}, combined cap ${fmtUsd(t.reduce((a, x) => a + (x.market_cap || 0), 0))}.\n\n` +
    `🚀 Top gainers:\n• ${gainers.map(tokenLine).join("\n• ")}\n\n` +
    `📉 Weakest:\n• ${losers.map(tokenLine).join("\n• ")}\n\n` +
    `🧠 Highest agent scores (momentum + liquidity + size + stability):\n• ${best.map(tokenLine).join("\n• ")}\n\n` +
    `⚠ ${alerts.length} anomaly alert${alerts.length === 1 ? "" : "s"} active. ` +
    (state.wallet ? `Your analyzed wallet health score is ${state.wallet.health}/100.` : "Paste a wallet address below and I'll grade its health too.") +
    `\n\nNot financial advice — a starting point for your own research.`;
}
function agentReply(raw) {
  const q = raw.toLowerCase();
  const t = state.tokens;
  if (!t.length) return "Still loading market data — try again in a moment.";
  if (/(brief|summary|today|overview|report)/.test(q)) return agentBrief();
  if (/(mover|gainer|pump|moon|up)/.test(q)) {
    return "🚀 <b>Biggest 24h movers</b>\n• " +
      topBy((a, b) => Math.abs(b.price_change_percentage_24h || 0) - Math.abs(a.price_change_percentage_24h || 0), 5).map(tokenLine).join("\n• ");
  }
  if (/(risk|danger|avoid|rug|scam)/.test(q)) {
    return "🛑 <b>Riskiest right now</b> (small cap + volatility + violent 24h moves)\n• " +
      topBy((a, b) => b.agent.risk - a.agent.risk, 5).map(tokenLine).join("\n• ") +
      "\n\nHigh risk ≠ guaranteed loss, but position sizing matters most exactly here.";
  }
  if (/(liquid|opportunit|buy|entry|undervalued)/.test(q)) {
    const picks = t.filter((x) => x.agent.turnover >= 0.08 && x.agent.score >= 55)
      .sort((a, b) => b.agent.score - a.agent.score).slice(0, 5);
    return picks.length
      ? "💧 <b>Liquid opportunities</b> (turnover ≥ 8% of market cap, score ≥ 55)\n• " + picks.map(tokenLine).join("\n• ")
      : "No token currently clears both my liquidity (≥8% turnover) and score (≥55) bars. Patience is a position.";
  }
  if (/(safe|large|stable|conservative)/.test(q)) {
    return "🏦 <b>Largest / most established</b>\n• " +
      topBy((a, b) => (b.market_cap || 0) - (a.market_cap || 0), 5).map(tokenLine).join("\n• ");
  }
  if (/(alert|anomal|spike|watch)/.test(q)) {
    const alerts = buildAlerts(t);
    return alerts.length
      ? "⚠ <b>Active alerts</b>\n• " + alerts.map((a) => a.text).join("\n• ")
      : "No anomalies detected in the current scan.";
  }
  if (/(score|how|work|model|explain)/.test(q)) {
    return "🧠 <b>How I score (0–100)</b>\n• Momentum 35% — 24h change via a tanh curve\n• Liquidity 35% — 24h volume ÷ market cap (can you exit?)\n• Size safety 20% — log market cap (micro-cap penalty)\n• Stability 10% — inverse 7-day sparkline volatility\n\nRisk is scored separately from size, volatility and move violence. Everything runs locally in your browser; market data comes from CoinGecko, wallet data from Solana RPC.";
  }
  if (/(wallet|portfolio|holding)/.test(q)) {
    return state.wallet
      ? `◎ Last analyzed wallet: <b>${state.wallet.sol.toFixed(4)} SOL</b>, ${state.wallet.tokenCount} SPL token account(s) with balance, health <b>${state.wallet.health}/100</b>. Scroll to the wallet analyzer for detail.`
      : "Paste any Solana address into the wallet analyzer below — I read it via public RPC (getBalance + getTokenAccountsByOwner), no connection or signing needed.";
  }
  const named = t.find((x) => q.includes(x.name.toLowerCase()) || q.includes((x.symbol || "").toLowerCase()));
  if (named) {
    return `🔎 ${tokenLine(named)}\nMarket cap ${fmtUsd(named.market_cap)}, 24h volume ${fmtUsd(named.total_volume)} ` +
      `(turnover ${Math.round(named.agent.turnover * 100)}%). Sub-scores — momentum ${Math.round(named.agent.momentum)}, ` +
      `liquidity ${Math.round(named.agent.liquidity)}, size ${Math.round(named.agent.size)}, stability ${Math.round(named.agent.stability)}.`;
  }
  return "I can brief you on the long tail. Try: <b>“today's brief”</b>, <b>“biggest movers”</b>, <b>“riskiest tokens”</b>, <b>“liquid opportunities”</b>, <b>“alerts”</b>, or name a token like <b>“bonk”</b>.";
}
function askAgent(text) {
  addMsg(esc(text), "user");
  setTimeout(() => addMsg(agentReply(text), "agent"), 260);
}

/* ---------- Solana wallet analysis via public RPC ---------- */
async function rpc(method, params) {
  const res = await fetch(SOLANA_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  if (!res.ok) throw new Error("Solana RPC HTTP " + res.status);
  const json = await res.json();
  if (json.error) throw new Error("Solana RPC: " + (json.error.message || "error"));
  return json.result;
}
function isValidSolanaAddress(a) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);
}
async function analyzeWallet(address) {
  const box = $("walletResult");
  if (!isValidSolanaAddress(address)) {
    box.innerHTML = `<p class="empty">That doesn't look like a Solana address (base58, 32–44 characters). Check and retry.</p>`;
    return;
  }
  $("walletBtn").disabled = true;
  box.innerHTML = `<p class="empty">Reading wallet from Solana mainnet-beta RPC…</p>`;
  try {
    const [balance, classic, token2022] = await Promise.all([
      rpc("getBalance", [address]),
      rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]),
      rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_2022_PROGRAM }, { encoding: "jsonParsed" }])
        .catch(() => ({ value: [] }))
    ]);
    const sol = (balance.value || 0) / 1e9;
    const accounts = [...(classic.value || []), ...(token2022.value || [])]
      .map((a) => {
        const info = a.account.data.parsed.info;
        return { mint: info.mint, amount: info.tokenAmount.uiAmount || 0,
                 decimals: info.tokenAmount.decimals };
      })
      .filter((a) => a.amount > 0)
      .sort((a, b) => b.amount - a.amount);
    const stableMints = ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                         "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"];
    const hasStable = accounts.some((a) => stableMints.includes(a.mint));
    /* Health: SOL gas reserve 30, diversification 30, stablecoin buffer 20,
       unknown-mint exposure 20 (fewer unrecognised mints = healthier). */
    const gasScore = sol >= 0.5 ? 30 : sol >= 0.05 ? 20 : sol > 0 ? 10 : 0;
    const divScore = accounts.length === 0 ? 8 : clamp(accounts.length * 6, 0, 30);
    const stableScore = hasStable ? 20 : 0;
    const unknown = accounts.filter((a) => !KNOWN_MINTS[a.mint]).length;
    const unknownScore = accounts.length === 0 ? 20
      : Math.round(20 * (1 - unknown / accounts.length));
    const health = Math.round(gasScore + divScore + stableScore + unknownScore);
    state.wallet = { address, sol, tokenCount: accounts.length, health };
    const verdict = health >= 75 ? "Healthy 🟢" : health >= 50 ? "Fair 🟡" : health >= 30 ? "Fragile 🟠" : "At risk 🔴";
    const notes = [];
    if (sol < 0.05) notes.push("SOL reserve is very low — you may struggle to pay transaction fees.");
    if (!hasStable) notes.push("No USDC/USDT buffer detected; a stablecoin reserve cushions long-tail drawdowns.");
    if (unknown > 0) notes.push(unknown + " holding(s) are unrecognised mints — verify each contract before trusting its value (airdrop/scam tokens are common).");
    if (accounts.length > 25) notes.push("Many token accounts — consider consolidating dust positions.");
    if (!notes.length) notes.push("Balanced gas reserve, diversification and stablecoin buffer. Keep monitoring alerts.");
    box.innerHTML = `
      <div class="health">
        <div class="ring" style="--p:${health}"><strong>${health}</strong></div>
        <div>
          <strong>${verdict}</strong> · ${sol.toFixed(4)} SOL · ${accounts.length} SPL holding(s)
          <p class="mono">${esc(address)}</p>
          <p>${notes.map(esc).join(" ")}</p>
        </div>
      </div>
      ${accounts.length ? `<div class="table-wrap"><table class="holdings">
        <thead><tr><th>Token / mint</th><th class="num">Balance</th></tr></thead>
        <tbody>${accounts.slice(0, 15).map((a) => `<tr>
          <td>${KNOWN_MINTS[a.mint] ? esc(KNOWN_MINTS[a.mint]) : "Unknown mint"}<br><span class="mono">${esc(a.mint)}</span></td>
          <td class="num">${a.amount.toLocaleString("en-US", { maximumFractionDigits: 6 })}</td></tr>`).join("")}
        </tbody></table></div>
        ${accounts.length > 15 ? `<p class="fineprint">Showing top 15 of ${accounts.length} holdings by raw balance.</p>` : ""}`
      : `<p class="empty">No SPL token balances found for this wallet.</p>`}`;
    addMsg(`◎ Wallet analyzed: <b>${sol.toFixed(4)} SOL</b>, ${accounts.length} SPL holding(s), health <b>${health}/100</b> (${verdict}). ${esc(notes[0])}`, "agent");
  } catch (err) {
    box.innerHTML = `<p class="empty">Could not read this wallet (${esc(err.message)}). The public RPC may be rate-limiting — wait a few seconds and retry.</p>`;
  } finally {
    $("walletBtn").disabled = false;
  }
}

/* ---------- Wiring ---------- */
function refreshKeyStatus() {
  const has = !!(localStorage.getItem(API_KEY_STORAGE) || "").trim();
  $("keyStatus").textContent = has ? "✓ Demo key saved in this browser." : "No key saved — using unauthenticated limits.";
  $("apiKeyInput").value = has ? "••••••••••••" : "";
}
document.addEventListener("DOMContentLoaded", async () => {
  $("year").textContent = new Date().getFullYear();
  refreshKeyStatus();
  addMsg("👋 I'm <b>TailWatch</b>, your on-device long-tail agent. I score Solana-ecosystem tokens from CoinGecko data and can grade any Solana wallet via public RPC. Loading the market now…", "agent");
  $("refreshBtn").addEventListener("click", async () => {
    $("refreshBtn").disabled = true;
    await fetchMarket(true);
    $("refreshBtn").disabled = false;
    addMsg(agentBrief(), "agent");
  });
  $("searchInput").addEventListener("input", renderTable);
  $("sortSelect").addEventListener("change", renderTable);
  $("chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("chatInput").value.trim();
    if (v) { askAgent(v); $("chatInput").value = ""; }
  });
  document.querySelectorAll("[data-ask]").forEach((b) =>
    b.addEventListener("click", () => askAgent(b.getAttribute("data-ask"))));
  $("walletForm").addEventListener("submit", (e) => {
    e.preventDefault();
    analyzeWallet($("walletInput").value.trim());
  });
  $("saveKeyBtn").addEventListener("click", async () => {
    const v = $("apiKeyInput").value.trim();
    if (v && !v.startsWith("•")) {
      localStorage.setItem(API_KEY_STORAGE, v);
      try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* ignore */ }
      refreshKeyStatus();
      await fetchMarket(true);
    }
  });
  $("clearKeyBtn").addEventListener("click", () => {
    localStorage.removeItem(API_KEY_STORAGE);
    refreshKeyStatus();
  });
  await fetchMarket(false);
  addMsg(agentBrief(), "agent");
});
