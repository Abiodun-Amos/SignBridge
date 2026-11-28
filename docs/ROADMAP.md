# Roadmap: brick by brick

Each brick ends with something that works and is tested. No dates: each one
moves at whatever pace the team has.

## Brick 1 — Data contract ✅
Sample format (sequences; hands + body + face), keypoint layout v1,
consent scopes, automatic validation, vocabulary registry (NSL and ASL
seed lists), text → signs plan with fingerspelling fallback, file dataset
store, importer for the July dataset, 15 tests.

## Brick 2 — Capture tool
A web page that runs in a phone browser, with nothing to install.
- MediaPipe hand, pose and face landmarkers running in the browser
- Consent screen before the first recording
- Pick a sign → watch a reference → record → review → keep or redo
- Saves layout-v1 samples; exports them as files (offline-first) and, once brick 3 exists, uploads them
- Fixes the camera-mismatch problem for good: training data comes from the same kind of phone cameras the app will run on

## Brick 3 — Contribution platform
- API that receives uploads, runs validation, stores samples
- Pseudonymous contributor accounts; delete-my-data
- Review queue: verified signers accept or reject samples
- Vocabulary verification: Deaf signers confirm NSL entries
- Public progress page (samples per sign, signers per sign) so contributors can see what is still needed

## Brick 4 — Training pipeline
- Versioned dataset snapshots (sharded files, reproducible)
- Feature extraction from layout v1 (hand shape, hand position relative to body, motion)
- Models: fast static model for fingerspelling + sequence model for words
- Evaluation on signers the model has never seen (the number that predicts real-world use)
- Model registry with model cards: what data, which licences, accuracy per sign

## Brick 5 — Sign → Speech app
Favour's screens on real models. On-device inference where possible, so
the app works without internet in a hospital or bank.

## Brick 6 — Speech → Sign
Sign asset library keyed by gloss (Daniel's avatar clips or recorded
video), contributable like samples. Hooks onto `plan_signs()`, which
already exists.

## Brick 7 — Community and governance
Deaf advisory group, interpreter partnerships, contributor guidelines,
open dataset releases (only samples with `publish` consent).

## Later
Continuous signing (sentences, not single signs), NSL grammar-aware
translation, regional varieties and Hausa Sign Language, institution mode.

## Open decisions
1. **Licence for the code**: open source (e.g. Apache-2.0), or open core (pipeline open, hosted product closed)
2. **Licence for contributed data**: CC BY 4.0, or a more restrictive licence
3. **First language target**: NSL from the start, or ASL first while NSL data builds up
