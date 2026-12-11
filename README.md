# TailWatch Agent — Solana Long-Tail Intelligence

**Pitch:** An on-device AI agent that watches Solana's long tail for you — scoring ecosystem tokens from live CoinGecko market data, flagging anomalies, and grading any Solana wallet's health via public RPC, all in one static page with no backend and no wallet connection.

Built for the CoinGecko × Superteam Earn **“Long Tail” — AI Agents** track.

## What it does

- **Agent console** — ask in plain English (“today's brief”, “riskiest tokens”, “liquid opportunities”, “alerts”, or a token name). A transparent, deterministic scoring model runs entirely in the browser and answers with a risk/opportunity brief.
- **Token scoring (0–100)** — Momentum 35% (24h change via tanh), Liquidity 35% (24h volume ÷ market cap), Size safety 20% (log market cap), Stability 10% (inverse 7-day sparkline volatility), plus a separate risk score and Strong / Watch / Caution / Avoid signal.
- **Anomaly alerts** — |24h move| ≥ 15%, volume/market-cap turnover ≥ 35%, and 7-day sparkline trend reversals.
- **Wallet analyzer** — paste any Solana address to read its SOL balance and SPL token holdings (classic Token program + Token-2022) and get a 0–100 health score (gas reserve, diversification, stablecoin buffer, unrecognised-mint exposure). Read-only: no wallet connection, no signing, ever.
- **Graceful degradation** — responses are cached locally for 5 minutes; if CoinGecko rate-limits or is unreachable, the app serves the last cache, or clearly-labelled demo data, instead of a blank screen.

## Screenshots

![The problem TailWatch solves](screenshots/1-problem.png)
![Solana-ecosystem tokens scored by the agent](screenshots/2-token-scores.png)
![How CoinGecko data feeds the agent](screenshots/3-architecture.png)

## How Coingecko API is used

| Endpoint | Used for |
|---|---|
| `GET https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=solana-ecosystem&order=market_cap_desc&per_page=50&page=1&sparkline=true&price_change_percentage=24h` | Prices, market cap, 24h volume, 24h % change, market-cap rank, token icons, and 7-day sparkline series for the top 50 Solana-ecosystem tokens — the raw material for every score, alert and brief. |

- Works unauthenticated within CoinGecko's public rate limits.
- Users may optionally paste their own free CoinGecko **Demo API key** in the settings panel; it is sent as the `x-cg-demo-api-key` header and stored **only** in their browser's `localStorage`. No key is bundled in this repo.

All scores, signals and alerts shown by TailWatch are computed by TailWatch's own transparent model from CoinGecko data; they are not CoinGecko fields. Market data is attributed to CoinGecko wherever it is shown in the UI.

## How Solana is used

Public mainnet-beta JSON-RPC at `https://api.mainnet-beta.solana.com`:

| Method | Used for |
|---|---|
| `getBalance` | SOL balance of the analyzed wallet |
| `getTokenAccountsByOwner` (`jsonParsed`, Token program `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` and Token-2022 program `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) | SPL token holdings, mints and balances |

The address is only ever sent to the public RPC endpoint. Nothing is signed and no private key is requested.

## Run locally

No build step, no dependencies — plain HTML/CSS/JS.

```bash
cd superteam-longtail
python3 -m http.server 8000
# open http://localhost:8000
```

(Opening `index.html` directly via `file://` also works in most browsers, but a local server is recommended so `localStorage` caching behaves consistently.)

## Deploy on GitHub Pages

1. Push this folder's contents (`index.html`, `styles.css`, `app.js`, `README.md`) to a public GitHub repository, e.g. `tailwatch-agent`.
2. In the repo: **Settings → Pages → Build and deployment → Source: “Deploy from a branch”**, branch `main`, folder `/ (root)`, then **Save**.
3. After ~1 minute the demo is live at `https://<username>.github.io/tailwatch-agent/`.

## Project structure

```
index.html   Page structure and copy
styles.css   Dark, responsive UI (no framework)
app.js       CoinGecko fetch + cache/fallback, scoring model, agent chat,
             anomaly detection, Solana RPC wallet analysis
README.md    This file
SUBMISSION.md  Draft answers for the Superteam Earn submission form
```

## AI disclosure

AI tools were used to help write and review this project's code and copy. The “agent” in the product is a transparent, deterministic rules + scoring model that runs on-device in the user's browser — it is not a hosted LLM, and the UI says so. Market data is real (CoinGecko), wallet data is real (Solana RPC); demo data is only a labelled fallback when the API is unreachable. Not financial advice.

## License

MIT — do what you like, no warranty.
