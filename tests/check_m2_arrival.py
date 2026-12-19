"""Recheck the arrival limit by running the forward T2 solver on every stand."""

from datetime import timedelta
from itertools import product

from backend.navigation import t2


def check():
    count = 0
    for gate, traffic in product(t2.graph()["gate_floors"], ("default", "busy")):
        trip = t2.Trip(
            gate=gate, traffic=traffic, origin="3F", start_at="2027-01-02T11:00:00+08:00",
            cutoff_at="2027-01-02T15:00:00+08:00", buffer_min=10,
        )
        evidence = t2.plan(trip).schedule.evidence
        latest = evidence.latest_full_at
        assert latest and latest == evidence.latest_flex_at, (gate, traffic, evidence)
        margins = [
            t2.plan(trip.model_copy(update={"start_at": latest + timedelta(minutes=minute)}),
                    preview=False).schedule.margin_s
            for minute in (0, 1)
        ]
        assert margins[0] >= trip.buffer_min * 60 > margins[1], (gate, traffic, latest, margins)
        count += 1
    print(f"Passed {count} forward rechecks at the latest minute and one minute later.")


if __name__ == "__main__":
    check()
