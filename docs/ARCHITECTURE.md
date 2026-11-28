# Architecture

## The pipeline

```
  SOURCES                    DATA                         MODELS                 PRODUCT
  ───────                    ────                         ──────                 ───────
  Contributors ─┐
  (capture app) │
                ├──► validate ──► dataset store ──► snapshot ──► train ──► model ──► Sign→Speech app
  Public        │   (automatic)   + review queue    (versioned)   + evaluate  registry
  datasets ─────┘                 (human)
  (importers)
                                  vocabulary registry ─────────────────────────────► Speech→Sign
                                  (signs per language, verified status, assets)
```

Everything left of "train" speaks one format: the **Sample** defined in
`signbridge/sample.py`. That is what lets the pipeline run with any amount of
data: 0 samples, 60,000 imported ones, or a mix of imported and contributed.

## The data contract

### Sample
One person performing one sign once.

| Field | Meaning |
|---|---|
| `frames` | float32 `[T, 98, 3]`: T frames, 98 points, x/y/z. NaN = not detected that frame |
| `language` | `nsl`, `asl`, `hsl`, ... |
| `gloss` | which sign, e.g. `HELLO`; must exist in that language's vocabulary |
| `signer_id` | pseudonymous; never a real name |
| `dominant_hand` | `right` / `left` / `unknown`. Left-handed samples get mirrored for training |
| `consent` | consent-text version + scopes (`train`, `evaluate`, `publish`) |
| `license` | what the sample may be used under |
| `source` | `contribution` or `import:<dataset>` |
| `review` | `pending` → `accepted` / `rejected` |
| `layout_version` | which keypoint layout it was recorded with |

### Keypoint layout v1 (98 points)
| Group | Points | Why |
|---|---|---|
| left_hand | 21 | handshape |
| right_hand | 21 | handshape; many signs use both hands |
| pose | 25 | where the hands are relative to the body |
| face | 31 | eyebrows (questions), lips (mouthing), nose (reference) |

The face subset is engineering's first proposal and should be reviewed
with Deaf signers. Layouts are versioned: improving one adds v2 and leaves
v1 samples valid.

### Consent scopes
A sample is only used for what its contributor agreed to. Training reads
samples with `train`; a public dataset release includes only `publish`.
Consent texts get a version number so that what each contributor saw is
on record.

## Design decisions, and why

**Landmarks instead of video.** Video holds faces, rooms, sometimes other
people. Landmarks are about 1 KB per frame and identify no one by sight.
Cost: if a better landmark model comes out, past contributions cannot be
re-processed. Accepted. An opt-in "also keep my video" consent scope can be
added later for contributors who choose it.

**Sequences for everything.** A still letter is just a short sequence of
near-identical frames. One format, one pipeline, and motion signs work from
day one.

**Vocabulary as data.** Signs live in YAML, not code. A linguist can add a
sign or mark one verified without touching Python.

**Word-by-word for now.** `plan_signs()` maps English words to signs one by
one and fingerspells unknown words. NSL has its own grammar (word order,
dropped words such as "am"), so this is glossing rather than translation.
Grammar-aware translation is a later brick and needs NSL linguists.

**File store first, cloud later.** One `.npz` per sample plus a manifest
runs on a laptop. The same interface will later sit on object storage and
a database. Bulk datasets will move to sharded snapshot files at brick 4:
60,000 tiny files take about 270 MB on disk, mostly filesystem overhead.
