# Contributing to SignBridge

## Ways to help

**Signers (Deaf and hearing).** Record signs with the capture tool
(capture/README.md). Recordings store body-point coordinates only, never your face or
video.

**Deaf signers, interpreters, linguists.** Check that NSL vocabulary entries
are right, and review recorded samples. Vocabulary lives in
`vocabulary/nsl.yaml`. Every entry is `verified: false` until someone
qualified confirms it.

**Engineers.** Pick a brick from docs/ROADMAP.md. Read docs/ARCHITECTURE.md
first; the data contract in `signbridge/` is shared by everything.

**Designers.** The app follows the SignBridge design system (Favour TL,
July 2026).

## Adding a sign to the vocabulary

Add an entry to `vocabulary/<language>.yaml`:

```yaml
- gloss: MEDICINE          # UPPERCASE, underscores, unique in the file
  kind: word               # letter | number | word | phrase | control
  motion: dynamic          # static | dynamic
  english: [medicine, drug, drugs]   # spoken words that map to this sign
  category: health
  verified: false          # set true only after a Deaf signer / interpreter confirms
  notes: ""
```

Then run `python -m signbridge export-web` (updates the capture tool's sign
list), `python -m pytest`, and open a pull request.

## Code rules

- Never hard-code keypoint indices; use `signbridge.layout`.
- Every new feature comes with tests; `python -m pytest` must pass.
- Never commit real contributor data, model files or secrets (see .gitignore).
- Write for the next person: explain *why* in comments, not just what.
