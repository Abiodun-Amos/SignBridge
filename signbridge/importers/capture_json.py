"""
Importer for recordings exported from the capture tool (capture/).

The capture tool downloads a file named like
    signbridge-recordings-2026-11-29.json.gz   (gzip, modern browsers)
    signbridge-recordings-2026-11-29.json      (plain, older browsers)

Format ("signbridge-capture", version 1):
    {
      "format": "signbridge-capture", "version": 1, "layout": "v1",
      "samples": [
        {
          "meta": { ...SampleMeta fields... },
          "num_frames": T,
          "frames": "<base64 float32 little-endian, T*98*3>",
          "world": "<same, or null>",
          "blendshapes": "<base64 float32, T*52, or null>",
          "timestamps": "<base64 float64, T, or null>"
        }, ...
      ]
    }

Arrays are base64 binary rather than JSON numbers: about a third of the
size, which matters for contributors on mobile data.
"""

import base64
import gzip
import json

import numpy as np

from ..layout import get_layout, BLENDSHAPES_V1
from ..sample import Sample, SampleMeta

FORMAT = "signbridge-capture"
SUPPORTED_VERSIONS = (1,)


def _decode(b64, dtype, shape):
    if b64 is None:
        return None
    arr = np.frombuffer(base64.b64decode(b64), dtype=np.dtype(dtype).newbyteorder("<"))
    return arr.reshape(shape).astype(dtype)


def read_export(path):
    with open(path, "rb") as f:
        raw = f.read()
    if raw[:2] == b"\x1f\x8b":           # gzip magic number
        raw = gzip.decompress(raw)
    doc = json.loads(raw.decode("utf-8"))
    if doc.get("format") != FORMAT or doc.get("version") not in SUPPORTED_VERSIONS:
        raise ValueError(f"{path}: not a SignBridge capture export (format={doc.get('format')}, "
                         f"version={doc.get('version')})")
    return doc


def iter_samples(path):
    doc = read_export(path)
    for item in doc["samples"]:
        meta = SampleMeta.from_dict(item["meta"])
        T = int(item["num_frames"])
        K = get_layout(meta.layout_version).num_points
        yield Sample(
            _decode(item["frames"], np.float32, (T, K, 3)),
            meta,
            world=_decode(item.get("world"), np.float32, (T, K, 3)),
            blendshapes=_decode(item.get("blendshapes"), np.float32, (T, len(BLENDSHAPES_V1))),
            timestamps=_decode(item.get("timestamps"), np.float64, (T,)),
        )
