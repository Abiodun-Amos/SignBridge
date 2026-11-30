# Roadmap: brick by brick

Each brick ends with something that works and is tested. No dates: each one
moves at whatever pace the team has.

## Brick 1 — Data contract ✅
Sample format (sequences; hands + body + face), keypoint layout v1,
consent scopes, automatic validation, vocabulary registry (NSL and ASL
seed lists; NSL 236 signs, motion signs marked and length-checked), text → signs plan with fingerspelling fallback, file dataset
store, importer for the July dataset, licences, 24 tests.

## Brick 2 — Capture tool ✅
A web page that runs in a phone browser, with nothing to install.
- MediaPipe hand, pose and face landmarkers running in the browser
- Consent screen before the first recording
- Pick a sign → watch a reference → record → review → keep or redo
- Records image coordinates, 3D world coordinates, face expression scores and real frame timing, so every recording can later animate the avatar
- Saves layout-v1 samples on the phone; exports one gzip file; `import-capture` brings it into the dataset. Upload comes with brick 3
- Built: consent v1 (docs/consent/v1.md), 236-sign list with search and categories, live tracking feedback, automatic trimming, quality checks, replay before keeping, delete and withdraw. Tested end to end in a phone-sized browser with a stand-in tracker; still needs a test with the real tracker on real phones
- Record first, track after (Nov 2026): the first phone test tracked live at 2–3 frames per second, too few for moving signs. Frames are now captured at 20 per second and read afterwards, so motion is smooth on any phone at the cost of a short wait
- Video importer (Nov 2026): one video of several signs, with the hands resting between them, becomes one recording per sign, labelled from a typed list; same tracker, checks and upload. For the signer's own videos or videos used with permission
- Not yet: reference videos showing each sign (needs the avatar or recorded examples)
- Fixes the camera-mismatch problem for good: training data comes from the same kind of phone cameras the app will run on

## Brick 3 — Contribution platform ✅ (built; needs the Supabase project switched on)
- API that receives uploads, runs validation, stores samples
- Pseudonymous contributor accounts; delete-my-data
- Review queue: verified signers accept or reject samples
- Vocabulary verification: Deaf signers confirm NSL entries
- Public progress page (samples per sign, signers per sign) so contributors can see what is still needed
- Built (Nov 2026) on Supabase: anonymous contributor accounts, upload after "Keep" with an offline queue, status shown to contributors, delete one or all uploads, withdraw consent deletes everything; review page with skeleton replay, reasons, keyboard shortcuts, and an admin-only "Add a reviewer" box (invite by email, no SQL); `sync` and `delete-signer` commands; consent v2. Access rules tested on PostgreSQL (19 tests). Setup: docs/SETUP_SUPABASE.md
- Public progress counts (accepted recordings and people per sign) show in the capture app's sign list
- **"Teach SignBridge this sign"**: the brick 2 capture flow inside the app, so any user can contribute a missing sign

## Brick 4 — Training pipeline
- Versioned dataset snapshots (sharded files, reproducible)
- Feature extraction from layout v1 (hand shape, hand position relative to body, motion)
- Models: fast static model for fingerspelling + sequence model for words
- Evaluation on signers the model has never seen (the number that predicts real-world use)
- Model registry with model cards: what data, which licences, accuracy per sign
- **Offline-ready models**: every model is also exported small enough to run on the phone itself, so offline mode is possible in brick 5

## Brick 5 — Sign → Speech app
Favour's screens on real models.
- **Confirm before speaking**: the deaf user sees what was recognised and taps to speak it, or corrects it. In a hospital, a wrong word said aloud is worse than a short pause
- **Nigerian voice**: Nigerian-accented English for spoken output; Yoruba, Hausa and Igbo later
- **Offline mode**: recognition and speech run on the phone without internet, for hospitals and banks with poor signal
- **Conversation mode** (needs brick 6 too): both directions on one screen, split face to face, so a real back-and-forth needs no mode switching. The hearing person's half shows signs; the deaf person's half shows text and camera feedback

## Brick 6 — Speech → Sign: live realistic avatar
A realistic 3D avatar rendered live in the browser (not pre-recorded clips),
so it moves smoothly from sign to sign and can fingerspell any name. Hooks
onto `plan_signs()`, which already exists.
- **Recordings animate the avatar**: contributed recordings are retargeted onto the avatar's skeleton, smoothed, and approved by a reviewer before use. Hand-animated polish only for the most important signs
- Avatar requirements: every finger joint rigged separately (handshapes like M/N/E/S must be distinguishable), the 52 face expression controls (matching what recordings capture), and a licence that allows use on the web
- **Learn mode**: hearing people learn basic NSL from the same sign library (watch, then practise with the camera checking them). Also a possible revenue line

## Brick 7 — Community and governance
Deaf advisory group, interpreter partnerships, contributor guidelines,
open dataset releases (only samples with `publish` consent).

## Later
Continuous signing (sentences, not single signs), NSL grammar-aware
translation, regional varieties and Hausa Sign Language, institution mode.

## Features accepted (28 Nov 2026)
Conversation mode, confirm before speaking, Nigerian voice, "Teach SignBridge this sign", offline mode, learn mode, recordings animate the avatar. Each is listed under the brick that builds it.

## Decisions made (28 Nov 2026)
1. **Code: open core.** This core is Apache-2.0; the hosted product is closed.
2. **Contributed data: open**, CC BY 4.0 (only samples with `publish` consent).
3. **Avatar: live and realistic**, decided by Amos (currently building SignBridge alone)
4. **First language: Nigerian Sign Language**, the standard variety taught in Nigerian deaf schools and most widely used in the country. ASL data is imported only to bootstrap models, since NSL is historically derived from it.
