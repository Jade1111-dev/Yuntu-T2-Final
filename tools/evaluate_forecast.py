"""Evaluate the app's A3 predictor on held-out PHL boards matching the demo."""

import argparse
import csv
import gzip
import json
import math
import sys
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "frontend/src/decision/phl-evaluation.json"
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))
from backend.navigation.forecast import forecast, predict_board


def evaluate(rows, station, horizon, predict=predict_board):
    """Use only calendar features and past observations. Score unrounded seconds."""
    seen = set()
    errors = defaultdict(list)
    covered = 0
    for row in rows:
        if row["station"] != station or int(row["h"]) != horizon:
            continue
        at = datetime.fromisoformat(row["time"])
        target = datetime.fromisoformat(row["target"])
        if (at in seen or datetime.fromisoformat(row["seen"]) > at
                or target - at != timedelta(minutes=horizon)
                or not at < datetime.fromisoformat(row["label_seen"]) <= target):
            raise ValueError("Duplicate or invalid time window")
        seen.add(at)
        readings = [float(row[f"lag{k}"]) for k in range(0, 31, 5)]
        median, high = predict(station, target.hour * 60 + target.minute,
                               target.weekday(), horizon, readings)
        truth = float(row["truth"]) * 60
        if not math.isfinite(truth) or truth < 0 or not 0 <= median <= high < math.inf:
            raise ValueError("Invalid board observation or quantile")
        errors[at.date()].append((abs(median - truth), abs(readings[0] * 60 - truth)))
        covered += truth <= high

    n = len(seen)
    if not n:
        raise ValueError("Missing held-out data for this station and horizon")
    days = sorted(errors)
    sums = [(math.fsum(m for m, _ in errors[d]), math.fsum(b for _, b in errors[d])) for d in days]
    return {
        "station": station, "horizon_min": horizon,
        "first": days[0].isoformat(), "last": days[-1].isoformat(),
        "days": len(days), "rows": n,
        "p50_mae_s": round(math.fsum(m for m, _ in sums) / n, 4),
        "last_reading_mae_s": round(math.fsum(b for _, b in sums) / n, 4),
        "days_lower_mae": sum(m < b for m, b in sums),
        "p90_covered": covered,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="path to GateMate/A3_wait")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    sample = forecast()
    with gzip.open(args.source / "results/test_predictions.csv.gz", "rt", encoding="utf-8") as f:
        result = evaluate(csv.DictReader(f), sample["station"], sample["horizon_min"])
    text = json.dumps(result, indent=2) + "\n"
    if args.check:
        if DEST.read_text(encoding="utf-8") != text:
            raise SystemExit("A3 validation summary is out of date")
    else:
        DEST.write_text(text, encoding="utf-8")
    print(text, end="")
