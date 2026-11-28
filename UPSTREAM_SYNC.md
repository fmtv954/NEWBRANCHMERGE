# Upstream Sync & License Boundary Manifest

## Upstream Baseline
- **Repository:** `https://github.com/LibreChat-AI/LibreChat.git` (`upstream`)
- **Pinned Tag:** `v0.8.9`
- **Pinned Commit:** `d4e85d2205c78413ee27d631d7e3b7313556f21d`
- **Upstream License:** MIT (`LICENSE` preserved unmodified)
- **Package Manager:** `npm@11` workspaces (`api`, `client`, `packages/*`)

## Architectural & License Boundaries
1. **MongoDB (Upstream Domain — Untouched):**
   - Users, Auth/SSO, Conversations, Tree Messages (`parentMessageId`), Agents, MCP Servers, Presets, and Memories remain in LibreChat's native `@librechat/data-schemas` Mongoose collections.
2. **PostgreSQL `?schema=workspace` (Branch + Canvas Domain):**
   - Custom `WorkspaceProject`, `WorkspaceBranch`, `PassageAnnotation`, `CanvasDocument`, `CanvasBlock`, `DerivedDocument`, `EvidenceItem`, `EvidenceLink`, `MergeRecord`, `EvaluationRun`, `WorkspaceBillingAccount`, `ResearchPlusWallet`, `WalletHold`, `PricingRateCard`, `ResearchRun`, and `CompanionDevice` tables live exclusively in the `workspace` PostgreSQL schema (`packages/workspace-db`), leaving `public` (`pgvector` / `rag_api`) untouched.
3. **SearXNG Separate-Process Boundary (AGPL-3.0 Clean):**
   - SearXNG is **never** imported, linked, bundled, or modified inside any application package.
   - In local/companion mode (`packages/local-companion`) and self-hosted Docker (`docker-compose.override.yml`), unmodified SearXNG runs as an independent OS/container process bound to `127.0.0.1` and is queried strictly over standard HTTP JSON (`GET /search?format=json`).
4. **Open-Source Document Stack ($0 Commercial License Dependency):**
   - BlockNote core packages (`@blocknote/core`, `@blocknote/react`, `@blocknote/shadcn` `>=0.57`, MPL-2.0) — no GPL/commercial `@blocknote/xl-*` packages.
   - Word export via `docx` v9 (MIT), PDF via Playwright HTML-to-PDF (Apache-2.0), Markdown via unified/remark (MIT).

## Minimal Upstream Touchpoints (Rebase Checklist)
When rebasing onto a newer LibreChat tag (`git fetch upstream --tags && git rebase v0.8.x`):
1. `api/server/index.js`:
   - `POST /api/workspace/billing/webhook` (`express.raw`) mounted **before** `express.json()`.
   - `app.use('/api/workspace', routes.workspace)` mounted alongside API routes.
   - `attachCompanionWebSocketServer(server)` attached with `noServer: true` on `/api/workspace/companion/ws`.
2. `api/server/routes/index.js` & `api/server/routes/workspace.js`:
   - Thin CommonJS route wiring into `@librechat/workspace-api`.
3. `client/src/lib/rum/privacy.ts` & `client/src/lib/rum/privacy.spec.ts`:
   - Credential route redaction entries for `/api/workspace/companion/pairings` and `/api/workspace/research/keys`.
4. `client/src/style.css`:
   - `@source "../node_modules/@blocknote/shadcn";` directive for Tailwind v4 scanning.
5. `client/src/locales/en/translation.json`:
   - `com_workspace_*` localization keys.
6. `packages/data-provider`:
   - React Query keys and typed client methods for `/api/workspace/*`.
7. `client/src/components/Workspace/*`:
   - Selection Action Bar, Branch Review Pane, Face/Off & Mind/Meld Arena, BlockNote Canvas Editor, Evidence Drawer, Transparency Drawer, Research Settings, and Billing Modals.
