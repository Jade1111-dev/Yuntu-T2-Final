"""Pack GateMate A3's original LightGBM trees plus two board snapshots for offline use."""

import argparse
import base64
import csv
import gzip
import hashlib
import json
from datetime import datetime
from pathlib import Path
import sys
import struct

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'frontend/src/decision/phl-board.json'
MODEL_HASH = "84e2462e9bcf2fd2d64921e164ce76e1bb9b2e9cec9f4a2a93d9db390b4d505e"
ATTRIBUTION = (
    "PHL 看板数据 © Henry Williams (2026), CC BY 4.0 · GateMate 筛选、重采样与训练。"
    "https://huggingface.co/datasets/digitalhen/us-airport-wait-times · "
    "https://creativecommons.org/licenses/by/4.0/"
)
# Two deliberately contrasting examples, not a random evaluation set.
SLOTS = {
    '2026-12-03 14:35:00-05:00': 'default',
    '2026-11-06 12:20:00-05:00': 'busy',
}


def read_samples(source: Path):
    samples = {}
    with gzip.open(source / 'results/test_predictions.csv.gz', 'rt', encoding='utf-8') as f:
        for row in csv.DictReader(f):
            if row['station'] != 'B' or row['h'] != '20' or row['time'] not in SLOTS:
                continue
            # Only information observable at the decision time, never future readings,
            # experimental predictions or labels. The target field here is a timestamp.
            samples[SLOTS[row['time']]] = {
                'station': row['station'],
                'decision_at': row['time'].replace(' ', 'T'),
                'target_at': row['target'].replace(' ', 'T'),
                'horizon_min': int(row['h']),
                'observations_min': [float(row[f'lag{k}']) for k in range(0, 31, 5)],
            }
    if set(samples) != set(SLOTS.values()):
        raise ValueError('Missing historical samples')
    return samples


def pack(source: Path):
    raw = (source / 'models/board.json').read_bytes()
    if hashlib.sha256(raw).hexdigest() != MODEL_HASH:
        raise ValueError('Unrecognized A3 board export')
    model = json.loads(raw)
    splits = {}

    def encode(node):
        # Prefix encoding. A two-byte index identifies a (feature, threshold)
        # pair. 0xffff introduces an IEEE-754 double leaf, without quantization.
        if not isinstance(node, list):
            return struct.pack('<Hd', 0xffff, node)
        idx = splits.setdefault((node[0], node[1]), len(splits))
        return struct.pack('<H', idx) + encode(node[2]) + encode(node[3])

    def forest(trees):
        return base64.b64encode(b''.join(map(encode, trees))).decode('ascii')

    result = {
        'source': 'PHL-board-v1',
        'attribution': ATTRIBUTION,
        'sha256': MODEL_HASH,
        'features': model['features'],
        'offset': model['offset'],
        'stations': ['A-East', 'B', 'D/E'],
        'samples': read_samples(source),
        'p50': forest(model['p50']),
        'p90': forest(model['p90']),
        'splits': list(splits),
    }
    return json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n'


def audit(source: Path):
    """Optional full comparison with the reference A3 holdout predictions."""
    sys.path.insert(0, str(ROOT))
    from backend.navigation.forecast import predict_board
    peak, n = 0.0, 0
    with gzip.open(source / 'results/test_predictions.csv.gz', 'rt', encoding='utf-8') as f:
        for row in csv.DictReader(f):
            t = datetime.fromisoformat(row['target'])
            readings = [float(row[f'lag{lag}']) for lag in range(0, 31, 5)]
            p50, p90 = predict_board(row['station'], t.hour * 60 + t.minute, t.weekday(),
                                     int(row['h']), readings)
            peak = max(peak, abs(p50 - float(row['p50']) * 60), abs(p90 - float(row['p90']) * 60))
            n += 1
    if n != 94608 or peak > 1e-8:
        raise SystemExit(f'A3 audit failed, n={n}, error={peak}')
    print(n, 'PHL holdout rows. Max absolute quantile error vs A3 reference (seconds)', peak)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='path to GateMate/A3_wait')
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--audit', action='store_true', help='compare all 94,608 PHL rows')
    args = parser.parse_args()
    text = pack(args.source)
    if args.check or args.audit:
        if DEST.read_text(encoding='utf-8') != text:
            raise SystemExit('Forecast bundle is out of date')
    else:
        DEST.write_text(text, encoding='utf-8')
    print('Verified A3 model and 2 historical samples.', len(text.encode('utf-8')), 'bytes')
    if args.audit:
        audit(args.source)
