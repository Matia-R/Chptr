# Chptr

Chptr is a platform for creating and sharing blog posts. Documents save and sync in realtime across sessions, and can be published at anytime to a public URL.

This is a work in progress! An Early Access beta is set to go live Novemeber 2026.

## Goals 🎯

The goal for Chptr is to make a platform that focuses on the ergonomics of writing and sharing long-form content.

Exisiting platforms like [Medium](https://medium.com/) and [Substack](https://substack.com/) are excellent solutions for distribution but are somewhat lacking in the inspiration department. With Chptr, the aim is to create an editor that facilitates the entire creative process - from ideation, research, editing and sharing the finished work.

What if your whiteboard, countless tabs of sources, thesarus and LLM where all in the document with you? What if your human editor, or collaborator could work with you in the same document **in realtime**?

The hope is that we can build something that simplifies all the most archaic aspects of writing while keeping the messy parts that make it great.

## Is Chptr open source?

Yep! all of the code is available to read, fork or contribute. That said, the current infrastructure, hosting and CI doesn't lend itself to having many developers working on it at the same time (at least not cheaply).

If you're interested in helping with the project, please reach out myself directly: [Matia Raspopovic](https://github.com/Matia-R).

Thank you for your understanding 🫶

## How it works ⚙️

- **Write.** Documents open in a [BlockNote](https://www.blocknotejs.org/) editor (slash commands, code blocks with syntax highlighting, alert blocks, an in-editor AI prompt, and an inline thesaurus).
- **Keep drafts in sync.** The editor is backed by a [Yjs](https://yjs.dev/) document. Open sessions connect to a PartyServer room on Cloudflare, which is the only process that writes the live document back to the database.
- **Publish.** A published snapshot is a public article. Changing the author’s username or the slug leaves a redirect from the old path.
- **Organize.** The sidebar lists documents. Trashed documents can be restored; expired trash is removed on a schedule in the database.
- **Account.** Email and password sign-up, profile (name, username, avatar), and password change.

Inviting other people to a document is not a product flow yet. Permission rows exist so a connection can be allowed or refused, and the owner is created with the document.

In-editor AI calls Google Gemini through the [Vercel AI SDK](https://sdk.vercel.ai/) (`ai`, `@ai-sdk/google`). Those requests are rate-limited per user. The rest of the app runs without an AI key; prompts fail until one is set.

## Stack 🥞

| Piece                   | Role                                          |
| ----------------------- | --------------------------------------------- |
| Next.js 15 (App Router) | UI, server actions, route handlers            |
| tRPC + TanStack Query   | Typed API between the client and `src/server` |
| Supabase                | Auth, Postgres, row-level security            |
| PartyServer + Yjs       | Real-time document room (Cloudflare Worker)   |
| Tailwind CSS, Radix     | UI                                            |
| BlockNote               | Editor                                        |

## Repository layout 📁

```
src/app/                  Routes and UI
  documents/              Library and the editor (`/documents/[documentId]`)
  [username]/[slug]/      Public published article
  account/, login/, …     Auth and settings
  api/trpc/               tRPC endpoint
  api/partykit/           Connect and save callbacks for the collab room
  _components/            Shared UI, including the editor
src/server/               tRPC routers, database access, collab auth helpers
src/hooks/                Client hooks (collab session, publish, trash, …)
src/lib/                  Shared helpers (slugs, permissions, publish hashing)
src/utils/supabase/       Browser, server, and middleware Supabase clients
party/document.ts         Collab room: authorize, sync Y.Doc, debounce saves
wrangler.jsonc            Cloudflare Worker config for that room
migrations/               SQL source of truth (applied to Supabase separately)
```

tRPC routers live in `src/server/api/routers/` and are mounted in `src/server/api/root.ts`: `document`, `user`, and `aiPrompt`.

### How a document moves through the system

```
Browser (BlockNote + Y.Doc)
        │  WebSocket + Supabase access token
        ▼
PartyServer room  (party/document.ts, one room per document)
        │  HTTPS + shared secret + that user's token
        ▼
Next.js  /api/partykit/connect   load or create
         /api/partykit/save      persist Y.Doc bytes
        │
        ▼
Supabase   documents, document_permissions, document_state
           document_publications (+ redirects) for the public page
```

Signing in is Supabase Auth (email and password). Middleware refreshes the session, sends anonymous visitors to `/login`, and sends authenticated users who have not completed onboarding to `/onboarding` before they can open `/documents`.

Email signup stays on `/signup`. After the password form, Supabase emails a six-digit code and the same page asks for it, then continues to `/onboarding`. The **Confirm sign up** template in the Supabase dashboard (Authentication → Emails) has to include `{{ .Token }}` and must not use `{{ .ConfirmationURL }}`, or the message will still be a link. Custom SMTP is unchanged. Password reset and Google sign-in keep their own templates and `/auth/confirm`.

Creating a note navigates straight to a new id. The row is created when the collab room connects, after the connect route checks that the caller may create it. Later connections are authorized again. Saves run as that user, so row-level security still applies. The room debounces those writes; the stored blob is the full Y.Doc, not a change log.

Publishing copies the current blocks into `document_publications`. The public page renders that snapshot (it does not open the live Y.Doc). Old username/slug pairs redirect to the current path.

App features other than live sync — list, rename, trash, restore, profile, publish — go through tRPC.

Details, close codes, and edge cases: [PARTYKIT.md](./PARTYKIT.md) and [PARTYKIT_ARCHITECTURE.md](./PARTYKIT_ARCHITECTURE.md).

### Routes

| Path                                          | Who                               | What                                     |
| --------------------------------------------- | --------------------------------- | ---------------------------------------- |
| `/`                                           | Public                            | Placeholder                              |
| `/login`, `/signup`                           | Public                            | Sign-in and email verification           |
| `/onboarding`                                 | Signed in, not yet onboarded      | Author setup                             |
| `/documents`                                  | Signed in, onboarded              | Library; create a note                   |
| `/documents/[documentId]`                     | Signed in, onboarded, with access | Editor                                   |
| `/[username]/[slug]`                          | Public                            | Published article                        |
| `/api/trpc/[trpc]`                            | —                                 | tRPC                                     |
| `/api/partykit/connect`, `/api/partykit/save` | Collab worker                     | Load, create, and persist document state |

## Run it locally 💻

You need Node.js 22 or newer (this repo uses npm 10) and a Supabase project you can point the app at. The collab worker’s Wrangler release requires that runtime.

1. Install dependencies.

   ```bash
   npm install
   ```

2. Copy `[.env.example](./.env.example)` to `.env` and fill in your own values. Do not commit `.env`.

   | Variable                        | Purpose                                                               |
   | ------------------------------- | --------------------------------------------------------------------- |
   | `NEXT_PUBLIC_SUPABASE_URL`      | Supabase project URL                                                  |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key (client and server)                                 |
   | `NEXT_PUBLIC_PARTYKIT_HOST`     | Collab worker host. Local default: `localhost:1999`                   |
   | `PARTYKIT_SECRET`               | Shared secret. The Next.js app and the worker must use the same value |
   | `APP_URL`                       | URL the worker calls back to. Local: `http://localhost:3000`          |
   | `GOOGLE_GENERATIVE_AI_API_KEY`  | Google AI key for in-editor prompts. Optional for everything else     |

3. Apply the SQL in `[migrations/](./migrations/)`. `npm run dev` does not migrate the database. Follow [migrations/README.md](./migrations/README.md): most files go through Supabase `apply_migration`; two index files cannot run inside a transaction.

4. Start the app and the collaboration worker in two terminals.

   ```bash
   npm run dev
   npm run dev:partykit
   ```

   Next.js is at [http://localhost:3000](http://localhost:3000) (Turbopack). The collab worker listens on port 1999. `npm run dev:partykit` reads `APP_URL` and `PARTYKIT_SECRET` from `.env` and `.env.local`.

## Serve it ☁️

The Next.js app and the collab worker are deployed separately. They must share `PARTYKIT_SECRET`, and the worker’s `APP_URL` must be the public URL of the Next.js app. The client’s `NEXT_PUBLIC_PARTYKIT_HOST` must be the deployed worker host (no scheme). The Worker name is `chptr-collab` (`wrangler.jsonc`).

```bash
npm run build
npm run start          # or: npm run preview  (build, then start)
npx wrangler login
npm run deploy:partykit
npx wrangler secret put APP_URL
npx wrangler secret put PARTYKIT_SECRET
```

Step-by-step notes are in [PARTYKIT.md](./PARTYKIT.md).

## Scripts 📄

| Script                                  | What it does                |
| --------------------------------------- | --------------------------- |
| `npm run dev`                           | Next.js dev server          |
| `npm run dev:partykit`                  | Local collab worker         |
| `npm run build` / `start` / `preview`   | Production build and server |
| `npm run deploy:partykit`               | Deploy the collab worker    |
| `npm run check`                         | Lint and typecheck          |
| `npm run lint` / `lint:fix`             | ESLint                      |
| `npm run typecheck`                     | App and collab worker       |
| `npm run format:check` / `format:write` | Prettier                    |
| `npm test`                              | Unit tests                  |
| `npm run thesaurus:build`               | Rebuild thesaurus assets    |
| `npm run mlm:prepare`                   | Prepare experimental MLM assets |
| `npm run mlm:eval`                      | Run the historical 22-example MLM regression eval |
| `npm run thesaurus:eval:import`         | Import lexical-substitution benchmarks |
| `npm run thesaurus:eval:generate`       | Generate targeted evaluation examples |
| `npm run thesaurus:eval:prepare`        | Validate and partition the evaluation dataset |
| `npm run thesaurus:eval:run`            | Run thesaurus strategies and persist candidate traces |
| `npm run thesaurus:eval:judge`          | Estimate or run optional Gemini candidate judging |
| `npm run thesaurus:eval:judge:export`   | Export blinded batches for agent judging |
| `npm run thesaurus:eval:judge:import`   | Validate and import agent judgments |
| `npm run thesaurus:eval:report`         | Write comparison reports from a completed run |
| `npm run mlm:bench`                     | Run MLM inference benchmarks |

## Thesaurus

The editor includes a client-side English thesaurus. Select a word, or place the caret in or just after one, then cycle alternatives:

- macOS: `⌥Tab` next, `⌥⇧Tab` previous
- Windows/Linux: `Ctrl+Shift+.` next, `Ctrl+Shift+,` previous
- Toolbar: **Synonyms** on the selection toolbar, including mobile

The first press shows the first alternative inline. Repeat to cycle, including the original. Typing or moving the caret accepts the current word. Escape restores the original. Code blocks, multi-word selections, unknown words, and locked/offline editors are no-ops.

Lookups run entirely in the browser after `/thesaurus/oewn-2026.json` loads. There is no per-word network request. Rebuild the asset with `npm run thesaurus:build`. Attribution is in [`public/thesaurus/ATTRIBUTION.txt`](./public/thesaurus/ATTRIBUTION.txt).

Context is limited to the sentence around the target. Nearby words are lemmatized and weighted by token distance, then matched against lemmatized WordNet gloss keywords. Direct synonyms rank ahead of similar-sense candidates; hyponyms remain only as a penalized fallback when a sense is otherwise sparse. Adjective senses may also collect also-see and reverse also-see neighbours within two WordNet edges, keeping destination-sense metadata for later ranking work.

In development, [`/dev/thesaurus`](http://localhost:3000/dev/thesaurus) shows targeting, sentence context, candidate sources, ranking signals, and the shared diagnostic trace. The document editor also mounts a collapsible thesaurus inspector in development. That inspector can switch experimental ranking strategies for later lookups: WordNet baseline, model-only masked predictions, and hybrid WordNet-plus-model ranking. Production lookups stay on the baseline strategy and do not load a language model. The experiment write-up is in [`docs/thesaurus-mlm-experiment.md`](./docs/thesaurus-mlm-experiment.md). Offline dataset, judging, and reporting commands are documented in [`docs/thesaurus-eval.md`](./docs/thesaurus-eval.md).

V1 limits: English only; gloss overlap is still a weak sense signal; comparative forms that need “more/most” are skipped; WordNet near-synonyms can still be imperfect.

## More documentation

- [PARTYKIT.md](./PARTYKIT.md) — collaboration setup, security model, and the files involved
- [docs/thesaurus-mlm-experiment.md](./docs/thesaurus-mlm-experiment.md) — contextual language model thesaurus experiment
- [PARTYKIT_ARCHITECTURE.md](./PARTYKIT_ARCHITECTURE.md) — data flow, edge cases, and publish behavior
- [migrations/README.md](./migrations/README.md) — how schema changes are applied
