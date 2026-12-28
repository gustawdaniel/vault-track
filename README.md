# VaultTrack

**Open Source Expense Management Application**

[![Vercel](https://deploy-badge.vercel.app/?app=vault-track)](https://vaulttrack.org)

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

VaultTrack is a modern, high-performance, local-first personal finance application inspired by CashDroid Pro, YNAB, and GNUCash. It combines instant in-browser responsiveness with structured backend synchronization for LLM/MCP tools and automated bank connectors.

<p align="center">
  <img src="./apps/docs/public/images/receipt.png" alt="Receipt Scanning" width="49%">
  <img src="./apps/docs/public/images/assertions.png" alt="Balance Assertions" width="49%">
  <img src="./apps/docs/public/images/reports.png" alt="Reports" width="99%">
</p>

**[Live Demo](https://vaulttrack.org)** | **[Documentation](https://docs.vaulttrack.org)**

---

## 🚀 Key Features

*   **AI & MCP Native**:
    *   **MCP & LLM Interface**: Query, categorize, and reconcile your finances directly via LLM tools over structured SQL tables.
    *   **Receipt Scanning**: Instantly extract data from receipts using Google Gemini AI.
    *   **Smart Categorization**: Automatically suggests categories based on payee and items.
*   **Local-First & Real-Time Sync**: 
    *   Instant 0ms UI navigation powered by local `IndexedDB` and `Pinia`.
    *   Synchronizes plaintext JSON events and materialized relational tables across devices and background bank connectors using a 12-word pairing key.
*   **Multi-Device**: Seamlessly switch between desktop, mobile, and CLI/MCP.
*   **Comprehensive Tracking**:
    *   Manage multiple accounts (Cash, Bank, Investment, etc.).
    *   Track income, expenses, and transfers.
    *   **Split Transactions**: Divide a single transaction into multiple categories.
    *   Multi-currency support with automatic exchange rate handling.
    *   Categories and Projects organization.
*   **Balance Assertions**:
    *   Set verification checkpoints (Asserts) for your account balances at specific dates.
    *   **Proactive Integrity**: Verify that your recorded balance matches your actual bank statement.
    *   **Visual Diff**: Instantly see discrepancies (Red/Green indicators) in the transaction list.
    *   **Reconciliation Widget**: Dashboard widget to identify and fix all broken assertions across all accounts in one click.
*   **Advanced Reporting & Visualization**:
    *   **Interactive Charts**: Analyze monthly spending, cash flow forecasts, and category breakdowns.
    *   **Cash Flow Forecasting**: Project future balances based on recurring trends.
    *   **Currency Exchange Rates**: 
        *   Backend-synchronized daily exchange rates (Fiat & Crypto).
        *   View reports in any currency (USD, EUR, PLN, BTC, DOGE, etc.) with real-time conversion.
*   **Import/Export**:
    *   Full QIF (Quicken Interchange Format) import support.
    *   JSON backup and restore.

## 🛠 Tech Stack

*   **Frontend**: [Nuxt 3](https://nuxt.com) (Vue 3) + [Nuxt UI](https://ui.nuxt.com)
*   **Backend**: [Fastify](https://fastify.io/) (Node.js)
*   **Database**: 
    *   **Local**: `IndexedDB` (via `idb`)
    *   **Cloud**: [Turso](https://turso.tech) (LibSQL)
*   **AI Engine**: [Google Gemini](https://deepmind.google/technologies/gemini/) (Generative AI)
*   **State Management**: [Pinia](https://pinia.vuejs.org)
*   **Sync Engine**: Custom Event Sourcing with Long Polling.
*   **Self-Hosting**: You can host your own backend for maximum privacy! See the [Self-Hosting Guide](https://docs.vaulttrack.org/developer-guide/self-hosting).
*   **Testing**: Vitest

## 📦 Getting Started

### Prerequisites

*   Node.js 26 (the current LTS)
*   pnpm 10

### Installation

1.  **Clone the repository:**
    ```bash
    git clone https://github.com/gustawdaniel/vault-track.git
    cd vault-track
    ```

2.  **Install dependencies:**
    ```bash
    pnpm install
    ```

3.  **Start the development server:**
    ```bash
    pnpm --filter svelte dev
    ```
    The app will be available at `http://localhost:3005`.

### Building for Production

```bash
pnpm build
```

## 🏗 Architecture

### Offline Sync Engine

VaultTrack uses a unique **Event Sourcing** approach for synchronization, designed to be robust and conflict-free without requiring complex server-side databases (can run on serverless edge functions):

1.  **Local First**: All actions (creating a transaction, updating an account) are strictly local first. They generate an "Event" (e.g., `TRANSACTION_ADDED`, `ACCOUNT_UPDATED`).
2.  **Event Log**: These events are stored in `IndexedDB`.
3.  **Synchronization**:
    *   **Push**: The client debounces local changes and pushes new events to the server.
    *   **Pull**: The client uses Long Polling to wait for new events from other devices.
    *   **Merge**: Incoming events are merged into the local event log.
    *   **Replay**: The application state (Balances, Lists) is rebuilt by replaying the event log (Reducer pattern).
    *   **Atomic**: Events, the state built from them and the sync cursors are written in one IndexedDB transaction, so a tab killed half way loses nothing. Pulled events are applied in the order of the server log.
    *   **Snapshot**: A new device (or "Odśwież z serwera") first pushes what it has not sent, then loads the state from the backend's SQL tables and continues from the event the snapshot ends at.
4.  **Idempotency**: All writes are idempotent, preventing duplicate data issues even with unstable network connections.

### AI agents (MCP)

Agents work with an account through the MCP server at `https://api.vaulttrack.org/mcp` (stateless streamable HTTP). Make a key in the app (Sync tab, "Agenci AI"), with full or read-only access, and add it, e.g. to Claude Code:

```bash
claude mcp add --transport http vaulttrack https://api.vaulttrack.org/mcp --header "Authorization: Bearer vt_..."
```

*   **One key, one account**: a key opens only the data of the user who made it, and only `/mcp`. The database keeps its hash; revoking it does not touch the 12 words. It works until revoked, unless given an expiry, and may make 240 calls a minute.
*   **Reading**: `list_accounts`, `reconcile`, `query`, `history`, `bank_status`. `query` runs any `SELECT`, but never on the database, which holds every user: a separate process gets a copy of the user's own rows in memory, for at most 10 s. SQLite may only read there (no `ATTACH`, no extensions), and the process itself has no secrets, files, network or programs (Node's permission model).
*   **Writing** (full access): add, change, delete, split and import transactions; accounts, categories, projects and asserts; connecting and syncing banks. Agents never write SQL: every change is an event, so all devices get it.
*   **Undo**: every write returns a `batch_id`, and `undo` takes the whole batch back. Statement imports and bank syncs have none.

### Directory Structure

*   `apps/svelte`: **Main application** (Svelte 5 + Vite), deployed to Vercel at https://www.vaulttrack.org. All new work goes here.
    *   `src/App.svelte`: UI.
    *   `src/lib/sync.ts`: Event log in IndexedDB, push/pull and live sync (long polling).
    *   `src-tauri/`: Tauri shell for the desktop/Android builds.
*   `apps/backend`: Fastify API at https://api.vaulttrack.org (`/api/sync/*`, connectors, receipts), deployed to a VPS by GitHub Actions.
*   `apps/legacy-vue`: Previous Nuxt/Vue version, source code only. It is outside the pnpm workspace (no dependencies installed, not built or tested) and is kept for reading — by people and LLMs — as a reference while porting features to `apps/svelte`.

### Versions

*   **Node.js** is the newest LTS wherever we choose it: `engines` in every `package.json` (Vercel takes the version from there), the GitHub Actions workflows and the backend image (`node:26.15.1-alpine`). When a new LTS comes out (every October), move all of them together.
*   **`@types/node`** follows that Node major in every package, so the types never offer an API the runtime does not have.
*   **pnpm** is installed from npm in the Dockerfile at the version of `packageManager`, because Node 25+ no longer ships corepack.
*   Everything else is on its latest version, except these, which stay behind on purpose:

| Package | Stays on | Why |
| :--- | :--- | :--- |
| `typescript` | 6.0 | `typescript-eslint` supports TypeScript `<6.1` only, and TypeScript 7 (the native Go compiler) has no compiler API for it, `ts-jest` or `svelte-check` yet. Move once `typescript-eslint` supports 7. |
| `jschardet` (`libs/qif2json`) | 3.x | 4.x detects encodings differently (`UTF-8-SIG` for UTF-8 with a BOM, which `iconv-lite` does not know, and windows-1252 files as something else), which breaks parsing QIF files from banks. The tests in `libs/qif2json` catch it. |
| `better-sqlite3` (`apps/docs`) | 12.x | `@nuxt/content` requires `better-sqlite3@12.x` as a peer dependency. Move together with `@nuxt/content`. |

### Backend container

The backend image (`apps/backend/Dockerfile`) and `deploy/docker-compose.yml` limit what an attacker who gets code execution in the API can do:

*   The process runs as a non-root user (`node`, or the uid of the deploy user on the VPS) with every Linux capability dropped and `no-new-privileges`, so setuid binaries cannot give root back.
*   The root filesystem is read-only, and the app's code belongs to root, so the process cannot change itself. The image has no npm, yarn, corepack or apk, so nothing can be installed in it.
*   The port is published on `127.0.0.1` only, so the API is reachable just through the reverse proxy on the host.
*   Only `./data` (the SQLite database) is writable, and `./secrets` is mounted read-only. The deploy directory with `docker-compose.yml` and `.env` is not mounted, so the container cannot rewrite what the next deploy runs on the host (for example add `privileged: true` or a mount of `/`).

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1.  Fork the project.
2.  Create your feature branch (`git checkout -b feature/AmazingFeature`).
3.  Commit your changes (`git commit -m 'Add some AmazingFeature'`).
4.  Push to the branch (`git push origin feature/AmazingFeature`).
5.  Open a Pull Request.

## 📄 License

Distributed under the MIT License. See [LICENSE](LICENSE) for more information.

---

## 🗺️ Long Term Roadmap

Our development focus is strictly prioritized on the following key pillars:

1.  **Full Feature Parity with CashDroid**
    *   Bring back the complete feature set of the classic 2012 Android application, ensuring robust, proven functionality for personal finance management.
    *   Includes: Recurring transactions, advanced filtering, and specific report types.

2.  **Purchasing Power Analysis Layer (Inflation-Awareness)**
    *   A unique analytical layer that allows users to view their finances in **Real Terms** vs **Nominal Terms**.
    *   Analyze spending power relative to external economic metrics (e.g., Average Wage, Inflation/CPI baskets, Big Mac Index) rather than just raw currency numbers.
    *   "How much of the average national wage did I spend on groceries in 2015 vs today?"
