import json
import unittest

from backend.navigation.forecast import forecast
from tools.evaluate_forecast import DEST, evaluate


def row(at=0, **fields):
    return {
        "station": "B", "h": "20", "time": f"2026-11-01 08:{at:02}:00-05:00",
        "seen": f"2026-11-01 08:{at:02}:00-05:00",
        "target": f"2026-11-01 08:{20+at:02}:00-05:00",
        "label_seen": f"2026-11-01 08:{19+at:02}:30-05:00",
        "truth": "7", **{f"lag{k}": "4" for k in range(0, 31, 5)}, **fields,
    }


class ValidationTest(unittest.TestCase):
    def test_matching_station_and_horizon_with_untouched_labels(self):
        def predictor(station, minute, weekday, horizon, readings):
            self.assertEqual((station, weekday, horizon), ("B", 6, 20))
            self.assertEqual(readings, [4] * 7)
            self.assertIn(minute, (500, 505))
            return 360, 420

        result = evaluate([
            row(station="A-East"), row(h="5"), row(), row(5, truth="9"),
        ], "B", 20, predictor)
        self.assertEqual(result["rows"], 2)
        self.assertEqual(result["p50_mae_s"], 120)
        self.assertEqual(result["last_reading_mae_s"], 240)
        self.assertEqual(result["p90_covered"], 1)
        self.assertEqual(result["days_lower_mae"], 1)

    def test_rejects_duplicate_future_or_missing_records(self):
        for rows in ([row(), row()], [row(seen="2026-11-01 08:01:00-05:00")],
                     [row(truth="nan")], [row(h="5")]):
            with self.assertRaises(ValueError):
                evaluate(rows, "B", 20)

    def test_checked_in_summary_matches_demo_scope(self):
        result = json.loads(DEST.read_text(encoding="utf-8"))
        for mode in ("default", "busy"):
            sample = forecast(mode)
            for key in ("station", "horizon_min"):
                self.assertEqual(result[key], sample[key])
        self.assertEqual((result["rows"], result["days"], result["p90_covered"]), (7848, 45, 7115))
        self.assertEqual((result["p50_mae_s"], result["last_reading_mae_s"]), (73.8348, 78.211))
