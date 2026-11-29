// Loads Google's MediaPipe Holistic Landmarker in the browser and runs it on
// the camera. One model gives both hands, the body, the face, 3D world
// coordinates and the 52 face expressions in a single pass, which is far
// lighter on a phone than three separate trackers.

const LIB_VERSION = "1.2.3";   // pinned: an update must be tested before it reaches contributors
const LIB = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${LIB_VERSION}`;

// Tried in order. To self-host (most reliable), download the model once and
// put it at capture/models/holistic_landmarker.task.
const MODEL_URLS = [
  "./models/holistic_landmarker.task",
  "https://huggingface.co/litert-community/MediaPipe-HolisticLandmarker/resolve/main/holistic_landmarker.task",
  "https://storage.googleapis.com/mediapipe-models/holistic_landmarker/holistic_landmarker/float16/latest/holistic_landmarker.task",
];
const CACHE = "signbridge-models-v1";

// Download once, then keep it on the phone, so a second visit works on
// little or no data.
async function fetchModel(onStatus) {
  const cache = "caches" in self ? await caches.open(CACHE) : null;
  for (const url of MODEL_URLS) {
    try {
      const hit = cache && await cache.match(url);
      if (hit) return new Uint8Array(await hit.arrayBuffer());
      const res = await fetch(url);
      if (!res.ok) continue;
      const total = Number(res.headers.get("content-length")) || 0;
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        onStatus?.(total ? `Downloading the tracking model… ${Math.round((got / total) * 100)}%`
                         : `Downloading the tracking model… ${(got / 1e6).toFixed(1)} MB`);
      }
      const bytes = new Uint8Array(got);
      let o = 0;
      for (const c of chunks) { bytes.set(c, o); o += c.length; }
      if (bytes.length < 1e5) continue;            // an error page, not a model
      cache?.put(url, new Response(bytes)).catch(() => {});
      return bytes;
    } catch { /* try the next source */ }
  }
  throw new Error("Could not download the tracking model. Check your internet connection and try again.");
}

export async function createTracker(onStatus) {
  onStatus?.("Loading the tracking library…");
  let FilesetResolver, HolisticLandmarker, fileset;
  try {
    ({ FilesetResolver, HolisticLandmarker } = await import(`${LIB}/vision_bundle.mjs`));
    fileset = await FilesetResolver.forVisionTasks(`${LIB}/wasm`);
  } catch {
    throw new Error("Could not load the tracking tool. Check your internet connection, then go back and try again.");
  }
  const model = await fetchModel(onStatus);
  onStatus?.("Starting the tracker…");
  const options = (delegate) => ({
    baseOptions: { modelAssetBuffer: model, delegate },
    runningMode: "VIDEO",
    outputFaceBlendshapes: true,
    minPoseDetectionConfidence: 0.5,
    minFaceDetectionConfidence: 0.5,
    minHandLandmarksConfidence: 0.5,
  });
  let landmarker, delegate = "GPU";
  try {
    landmarker = await HolisticLandmarker.createFromOptions(fileset, options("GPU"));
  } catch {
    delegate = "CPU";                            // no usable graphics chip: slower
    landmarker = await HolisticLandmarker.createFromOptions(fileset, options("CPU"));
  }
  return new Tracker(landmarker, delegate);
}

class Tracker {
  constructor(landmarker, delegate) {
    this.landmarker = landmarker;
    this.delegate = delegate;   // "GPU" (graphics chip, fast) or "CPU" (slower)
    this.fps = 0;               // smoothed live tracking speed
    this.running = false;
    this.lastT = -1;
    this.generation = 0;   // each start() gets its own loop; old loops die
  }

  // Calls onResult(result, timeMs) for every camera frame until stop().
  start(video, onResult) {
    this.running = true;
    const gen = ++this.generation;
    const hasRVFC = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
    const tick = () => {
      if (!this.running || gen !== this.generation) return;
      if (video.readyState >= 2) {
        let t = performance.now();
        if (t <= this.lastT) t = this.lastT + 1;     // timestamps must strictly increase
        const prev = this.lastT;
        this.lastT = t;
        const result = this.landmarker.detectForVideo(video, t);
        if (prev > 0) this.fps = this.fps ? this.fps * 0.9 + (1000 / (t - prev)) * 0.1 : 1000 / (t - prev);
        onResult(result, t);
      }
      hasRVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
    };
    tick();
  }

  stop() { this.running = false; }

  // Reads one captured frame (an ImageBitmap). t in milliseconds; must keep
  // increasing across calls, so keep the real spacing between frames.
  detectAt(image, t) {
    if (t <= this.lastT) t = this.lastT + 1;
    this.lastT = t;
    return this.landmarker.detectForVideo(image, t);
  }
}

export async function openCamera(video) {
  if (!window.isSecureContext) {
    throw new Error("The camera only works on a secure (https) page. Open the SignBridge capture link, not a local file.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
  });
  video.srcObject = stream;
  await video.play();
  return stream;
}
