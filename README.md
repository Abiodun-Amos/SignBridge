# SignBridge

Two-way translation between sign language and speech, built in Nigeria for
Nigerian Sign Language first, on an open pipeline that any sign language can
plug into.

- **Sign → Speech:** a deaf person signs to a phone camera; SignBridge speaks and shows the words.
- **Speech → Sign:** a hearing person speaks; SignBridge shows the signs.

## How this project is built

SignBridge is built in **bricks**. Each brick works and is tested on its own,
and the next one stands on it. The full plan is in [docs/ROADMAP.md](docs/ROADMAP.md).

| Brick | What it is | Status |
|---|---|---|
| 1 | Data contract: sample format, vocabulary, validation, dataset store | ✅ done |
| 2 | Capture tool: record signs in a phone browser, no install | ✅ done, see [capture/](capture/README.md) |
| 3 | Contribution platform: upload, review, delete-my-data | ✅ built; switch on with [docs/SETUP_SUPABASE.md](docs/SETUP_SUPABASE.md) |
| 4 | Training pipeline: sequence models, signer-independent evaluation | next |
| 5 | Sign → Speech app (Favour's design) on trained models | |
| 6 | Speech → Sign: sign asset library (clips / avatar) | |
| 7 | Community and governance: Deaf advisory, verification, open releases | |

## The three ideas everything rests on

1. **No dependence on any one dataset.** Public datasets get imported to
   bootstrap. Contributed recordings are added over time. Both go through the
   same format and the same checks.
2. **Landmarks, not video.** Recordings store body-point coordinates only,
   never faces or rooms. Contributors keep their privacy, and uploads stay
   small on mobile data.
3. **Every sign is a sequence.** Still letters and moving signs share one
   format. Motion signs (J, Z, HAPPY, GOOD MORNING, GOOD AFTERNOON, GOOD
   EVENING and most real words) are marked `dynamic` in the vocabulary, and
   a contributed recording too short to contain the movement is rejected.

How the pieces fit: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Where data comes from, and what each licence allows: [docs/DATASETS.md](docs/DATASETS.md).

## Quick start

```bash
python -m venv venv
venv\Scripts\activate            # macOS/Linux: source venv/bin/activate
pip install -e ".[dev]"
python -m pytest                  # all tests should pass
node --test capture/tests/frames.test.mjs capture/tests/segment.test.mjs   # capture tool logic
# access-rule tests need a PostgreSQL server; they skip without one:
# SIGNBRIDGE_TEST_PG="host=localhost port=5432 user=postgres" python -m pytest

python -m signbridge vocab --language nsl
python -m signbridge translate --language nsl "Hello, I am Ada. Thank you doctor"
```

Bring the July bootstrap dataset into the new format (about 30 seconds):

```bash
python -m signbridge import-asl-alphabet path/to/asl_landmarks.csv --data data/
python -m signbridge stats --data data/
```

## Check recordings yourself

```bash
pip install -e ".[notebooks]"
jupyter notebook notebooks/01_check_recordings.ipynb
```
Point it at a file downloaded from the capture tool to see frames, speed,
which body parts were tracked, hand paths, face movement and skeleton
snapshots.

## Repository layout

```
signbridge/            core Python package (the data contract)
  layout.py            which body points are recorded, in what order
  sample.py            one recording: frames + metadata + consent
  validation.py        automatic quality checks
  vocabulary.py        signs per language; text -> signs plan
  store.py             where samples live, manifest, stats
  importers/           converters for public datasets and capture-tool exports
capture/               brick 2: the phone recording tool (static web page)
review/                brick 3: the review page for accepting or rejecting uploads
platform/supabase/     brick 3: database tables and access rules (SQL)
notebooks/             Jupyter notebooks (inspecting recordings; ML experiments from brick 4)
vocabulary/            nsl.yaml, asl.yaml: the signs SignBridge knows
tests/
docs/
```

## Contributing

Signers, engineers, designers, linguists and interpreters are all welcome.
Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

SignBridge is **open core**.
- This repository (the core pipeline) is open source under the Apache License 2.0: see [LICENSE](LICENSE).
- Contributed sign data is open under CC BY 4.0: see [DATA_LICENSE.md](DATA_LICENSE.md).
- The hosted SignBridge product and institution services are built on top of this core and are not part of this repository.

Imported datasets keep their own licences, recorded on every sample.
