# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

**This repo uses the single-context layout**: one `GLOSSARY.md` and one `docs/adr/` at the repo root. It is an npm-workspaces monorepo (`apps/*`, `packages/*`, `industry`, `site`, `modules/*`) but has a single business domain — the CarHOT industry-news site — so per-context glossaries are not needed.

## Before exploring, read these

- **`AGENTS.md`** at the repo root: the authoritative repo rules.
- **`GLOSSARY.md`** at the repo root, or **`GLOSSARY-MAP.md`** if one is later introduced: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in. In a multi-context layout, also check `apps/<context>/docs/adr/` and `packages/<context>/docs/adr/`.
- **`docs/`**: existing product docs (`architecture.md`, `selection.md`, `deploy.md`, `sources.md`, `customize.md`, `grouping.md`, `story-digest-evaluation.md`) describe the current system.

If `GLOSSARY.md` or `docs/adr/` don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

```
/
├── GLOSSARY.md
├── AGENTS.md
├── CLAUDE.md
├── docs/
│   ├── adr/
│   │   ├── 0001-....md
│   │   └── 0002-....md
│   ├── architecture.md
│   ├── selection.md
│   └── ...
├── apps/          # api, web, worker
├── packages/      # backend, contracts
├── industry/
├── site/
└── modules/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_
