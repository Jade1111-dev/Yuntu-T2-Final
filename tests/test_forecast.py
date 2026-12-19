"""Reference values from GateMate A3's untouched PHL test_predictions.csv.gz."""

from unittest import TestCase
from backend.navigation.forecast import forecast, predict_board


class ForecastTest(TestCase):
    def test_scenarios(self):
        self.assertEqual([forecast(s)[k] for s in ("default", "busy")
                          for k in ("p50_s", "p90_s", "delta_s")],
                         [420, 586, 0, 718, 992, 298])
        data = forecast()
        self.assertIn("Henry Williams", data["attribution"])
        self.assertIn("PHL", data["label"])
        self.assertNotIn("truth", data)
        data["observations_min"][0] = 100
        self.assertEqual(forecast()["observations_min"][0], 7)

    def test_quantiles_on_unseen_inputs(self):
        for station, minute, day, horizon, obs, med, high in [
            ("A-East", 305, 6, 5, [12, 14, 12, 3, 3, 12, 3], 12.328659405252347, 13.34667855831199),
            ("B", 310, 6, 10, [4] * 7, 4.001630781092365, 5.052541466925193),
            ("D/E", 330, 6, 30, [5, 6, 5, 5, 5, 6, 5], 5.632385510886365, 10.217783985210392),
            ("B", 895, 3, 20, [7, 8, 9, 11, 12, 9, 9], 7.000184900038169, 9.76846310124314),
            ("B", 760, 4, 20, [13, 10, 10, 8, 8, 8, 9], 11.969947747793638, 16.536990011554526),
        ]:
            with self.subTest(station=station, minute=minute):
                p50, p90 = predict_board(station, minute, day, horizon, obs)
                self.assertAlmostEqual(p50, med * 60, places=8)
                self.assertAlmostEqual(p90, high * 60, places=8)

    def test_rejects_unsupported_inputs(self):
        with self.assertRaises(ValueError):
            forecast("invalid")
        for args in [
            ("D2", 450, 0, 20, [3] * 7),
            ("B", 450, 0, 15, [3] * 7),
            ("B", 450, 0, 20, [3] * 6),
            ("B", 450, 0, 20, [float("nan")] * 7),
            ("B", 300, 0, 20, [3] * 7),
        ]:
            with self.assertRaises(ValueError):
                predict_board(*args)
