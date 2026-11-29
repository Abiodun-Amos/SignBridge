// Draws a SignBridge frame (layout v1) as a skeleton on a canvas.
// Shared by the capture app and the review page.

import { GROUPS } from "./layout.js";

const HAND_LINKS = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const POSE_LINKS = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24]];

export function drawFrame(canvas, image, video, light = false, background = null) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * devicePixelRatio) { canvas.width = w * devicePixelRatio; canvas.height = h * devicePixelRatio; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // map normalised video coords onto the canvas, matching object-fit: cover
  const vw = video?.videoWidth || 4, vh = video?.videoHeight || 3;
  const scale = Math.max(w / vw, h / vh), ox = (w - vw * scale) / 2, oy = (h - vh * scale) / 2;
  if (background) ctx.drawImage(background, ox, oy, vw * scale, vh * scale);
  const P = i => { const x = image[i * 3], y = image[i * 3 + 1]; return Number.isNaN(x) ? null : [ox + x * vw * scale, oy + y * vh * scale]; };
  const slot = (group, src) => GROUPS[group].start + GROUPS[group].source.indexOf(src);
  const line = (a, b) => { const p = P(a), q = P(b); if (p && q) { ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke(); } };

  ctx.lineCap = "round";
  ctx.strokeStyle = light ? "#2C2C2A" : "#FBF6EF";
  ctx.lineWidth = 4;
  POSE_LINKS.forEach(([a, b]) => line(slot("pose", a), slot("pose", b)));
  for (const [hand, color] of [["left_hand", "#5DCAA5"], ["right_hand", "#F0997B"]]) {
    ctx.strokeStyle = light ? "#2C2C2A" : color;
    ctx.lineWidth = 3;
    HAND_LINKS.forEach(([a, b]) => line(GROUPS[hand].start + a, GROUPS[hand].start + b));
    ctx.fillStyle = color;
    for (let k = 0; k < 21; k++) { const p = P(GROUPS[hand].start + k); if (p) { ctx.beginPath(); ctx.arc(...p, 4, 0, 7); ctx.fill(); } }
  }
  ctx.fillStyle = light ? "#2C2C2A" : "#FBF6EF";
  for (let k = 0; k < GROUPS.face.size; k++) { const p = P(GROUPS.face.start + k); if (p) { ctx.beginPath(); ctx.arc(...p, 2.5, 0, 7); ctx.fill(); } }
}
