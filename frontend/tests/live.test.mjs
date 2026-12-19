import assert from "node:assert/strict";
import { build } from "esbuild";
const bundle = await build({
  entryPoints: ["src/t2/live.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { liveRoute, initialLive, liveView, liveReducer } = await import(
  "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);

const epoch = Date.parse("2026-12-18T23:56:00+08:00");
const leg = {
  departure_at: new Date(epoch).toISOString(),
  arrival_at: new Date(epoch + 120000).toISOString(),
  duration_s: 120,
  mode: "transit",
  origin: { id: "school" },
  destination: { id: "metro" },
};

function stages(...parts) {
  let t = 0;
  return parts.map(
    ([kind, walk_s, service_s, floor = "3F", next_floor, name = kind]) => {
      const start = t;
      t += walk_s + service_s;
      return {
        kind,
        name,
        walk_s,
        service_s,
        floor,
        next_floor,
        start,
        end: t,
        path_xz: [
          [0, 0],
          [8, 2],
        ],
      };
    },
  );
}
const standard = stages(
  ["screen", 10, 5],
  ["security", 20, 40],
  ["shop", 0, 10],
  ["gate", 30, 0],
);
function run(route) {
  let state = initialLive(route);
  return (type, seconds, payload = {}) => {
    state = liveReducer(state, { type, at: seconds * 1000, ...payload });
    return liveView(state);
  };
}

// A single clock crosses midnight, handoff, queues and zero-walk stops.
{
  const route = liveRoute(leg, epoch + 300000, standard, false);
  const act = run(route),
    start = act("begin", 0);
  assert.equal(start.clock, epoch);
  assert.equal(start.duration, 415);
  assert.equal(start.eta, epoch + 415000);
  assert.equal(act("tick", 60).outdoorProgress, 0.5);
  assert.equal(act("tick", 120).phase, "transfer");
  assert.equal(act("tick", 299).outdoorProgress, 1);
  assert.equal(act("tick", 300).phase, "indoor");
  assert.equal(act("tick", 305).progress, 0.5);
  assert.equal(act("tick", 312).progress, 1);
  assert.equal(act("tick", 315).stageIndex, 1);
  assert.equal(act("tick", 376).stageIndex, 2);
  assert.equal(act("tick", 376).progress, 1);
  const arrived = act("tick", 1000);
  assert.equal(arrived.phase, "arrived");
  assert.equal(arrived.clock, start.eta);
  assert.equal(arrived.eta, start.eta);
  assert.equal(arrived.running, false);
  assert.equal(arrived.progress, 1);
  assert.equal(act("end", 1001).active, false);
}

// Settle at the old rate. Holding the traveler costs time, pausing does not.
{
  const act = run(liveRoute(null, epoch, standard, false));
  const start = act("begin", 10);
  assert.equal(start.phase, "indoor");
  assert.equal(act("speed", 13, { speed: 4 }).spent, 3);
  assert.equal(act("hold", 14).spent, 7);
  assert.equal(act("tick", 16).spent, 7);
  assert.equal(act("pause", 16).clock, epoch + 15000);
  assert.equal(act("tick", 999).clock, epoch + 15000);
  assert.equal(act("pause", 1000).holding, true);
  assert.equal(act("hold", 1001).eta, start.eta + 12000);
  assert.equal(act("tick", 1002).spent, 11);
  assert.equal(act("seek", 1002, { seconds: -4 }).spent, 0);
  assert.equal(act("speed", 1002, { speed: 0 }).speed, 4);
  assert.equal(act("seek", 1002, { seconds: 999 }).phase, "arrived");
  assert.equal(act("begin", 1003).spent, 0);
}

// The coffee panel and a replan pin the visible signed position. Between
// frames, the clock still runs when entering and leaving that hold.
{
  const act = run(liveRoute(null, epoch, standard, false));
  const start = act("begin", 0);
  act("speed", 0, { speed: 300 });
  const open = act("holding", 0.06, { hold: true });
  assert.equal(open.clock, epoch + 18000);
  assert.equal(open.spent, 0);
  const close = act("holding", 0.125, { hold: false });
  assert.equal(close.clock, epoch + 37500);
  assert.equal(close.spent, 0);
  assert.equal(close.eta, start.eta + 37500);
  const next = act("tick", 0.18);
  assert.equal(next.clock, epoch + 54000);
  assert.equal(next.spent, 16.5);
  act("pause", 0.18);
  assert.equal(act("holding", 10, { hold: true }).clock, next.clock);
  assert.equal(act("holding", 11, { hold: false }).spent, next.spent);
}

// A hold that spans cutoff must stop the clock at the deadline, even if
// the route would have finished by then without the hold.
{
  const cutoff = epoch + 120000;
  const act = run(liveRoute(null, epoch, standard, false, cutoff));
  act("begin", 0);
  const held = act("holding", 121, { hold: true });
  assert.equal(held.clock, cutoff);
  assert.equal(held.spent, 0);
  assert.equal(held.running, false);
  assert.equal(act("tick", 130).clock, cutoff);
}

// Stop at the start of the control service, never at the entrance screen.
// Overshooting the boundary in one frame must delay ETA until return.
for (const control of ["customs", "security"]) {
  const path = stages(["screen", 5, 5], [control, 20, 10], ["gate", 10, 0]);
  const act = run(liveRoute(null, epoch, path, true));
  const start = act("begin", 0);
  assert.equal(act("tick", 12).blocked, false);
  const block = act("tick", 37);
  assert.equal(block.spent, 30);
  assert.equal(block.eta, start.eta + 7000);
  assert.equal(block.blocked, true);
  assert.equal(block.running, true);
  assert.equal(block.progress, 1);
  assert.equal(act("seek", 37, { seconds: 1000 }).spent, 30);
  const returned = act("route", 40, {
    route: liveRoute(null, epoch, path, false),
  });
  assert.equal(returned.blocked, false);
  assert.equal(returned.eta, start.eta + 10000);
  assert.equal(act("tick", 49).stageIndex, 1);
  assert.equal(act("tick", 50).stageIndex, 2);
  assert.equal(act("tick", 100).clock, start.eta + 10000);
}

// Equipment replans must not jump backwards when a lift replaces two
// escalators. Keep stage fractions and absolute time through both changes.
{
  const before = liveRoute(
    null,
    epoch,
    stages(
      ["escalator", 2, 3, "B1", "1F"],
      ["escalator", 2, 3, "1F", "3F"],
      ["security", 20, 10],
      ["gate", 15, 0],
    ),
    false,
  );
  const after = liveRoute(
    null,
    epoch,
    stages(["lift", 12, 8, "B1", "3F"], ["security", 30, 20], ["gate", 25, 0]),
    true,
  );
  const act = run(before);
  act("begin", 0);
  const pick = act("route", 20, { route: after });
  assert.equal(pick.stageIndex, 1);
  assert.equal(pick.progress, 0.5);
  assert.equal(pick.spent, 35);
  assert.equal(pick.clock, epoch + 20000);
  assert.equal(act("tick", 42).blocked, true);
  const drop = act("route", 43, { route: before });
  assert.equal(drop.stageIndex, 2);
  assert.equal(drop.spent, 30);
  assert.equal(drop.clock, epoch + 43000);
  assert.equal(act("tick", 54).stageIndex, 3);
  assert.equal(
    act("route", 55, { route: liveRoute(null, epoch + 1000, standard, false) })
      .active,
    false,
  );
  const other = run(before);
  other("begin", 0);
  const updated = other("route", 35, {
    route: liveRoute(null, epoch, after.stages, false),
  });
  assert.equal(updated.spent, 60); // half the replacement service
  assert.equal(updated.clock, epoch + 35000);
  assert.equal(
    other("route", 36, { route: liveRoute(null, epoch, [], false) }).active,
    false,
  );
}
// A draft made 15 seconds ago must not rewind the traveler. While accepting
// a different gate the dot stays fixed, a running clock is never reset.
{
  const act = run(liveRoute(null, epoch, standard, false));
  act("begin", 0);
  act("tick", 25);
  act("holding", 25, { hold: true });
  const changed = liveRoute(
    null,
    epoch,
    stages(
      ["screen", 10, 5],
      ["walk", 10, 0],
      ["cafe", 30, 600],
      ["security", 10, 40],
      ["gate", 60, 0, "3F", null, "B253"],
    ),
    false,
  );
  const applied = act("anchor", 27, { route: changed, spent: 25, hold: false });
  assert.equal(applied.clock, epoch + 27000);
  assert.equal(applied.spent, 25);
  assert.equal(applied.stageIndex, 2);
  assert.equal(applied.active, true);
  assert.equal(act("tick", 28).spent, 26);
  act("pause", 29);
  const dropped = act("anchor", 30, { route: changed, spent: 27, hold: true });
  assert.equal(dropped.running, false);
  assert.equal(dropped.holding, true);
  act("pause", 31);
  assert.equal(act("tick", 40).spent, 27);
  act("hold", 40);
  assert.equal(act("tick", 41).spent, 28);
}
// A click can arrive between 80 ms ticks. Even then, settling a 300×
// clock at cutoff must prevent a jump back to the start or a late change.
{
  const cutoff = epoch + 30000;
  const original = liveRoute(null, epoch, standard, false, cutoff);
  const act = run(original);
  act("begin", 0);
  act("speed", 0, { speed: 300 });
  assert.equal(act("tick", 0.08).spent, 24);
  const closed = act("seek", 0.12, { seconds: 0 });
  assert.equal(closed.clock, cutoff);
  assert.equal(closed.spent, 30);
  assert.equal(closed.running, false);
  assert.equal(closed.seekRevision, 0);
  assert.deepEqual(act("pause", 1), closed);
  assert.deepEqual(act("seek", 2, { seconds: 0 }), closed);
  assert.deepEqual(
    act("anchor", 3, {
      route: liveRoute(null, epoch, stages(["gate", 20, 0]), false),
      spent: 0,
      hold: false,
    }),
    closed,
  );
  const restart = act("begin", 4, { route: original });
  assert.equal(restart.clock, epoch);
  assert.equal(restart.running, true);
  assert.equal(restart.spent, 0);
  assert.equal(act("seek", 4, { seconds: 115 }).clock, cutoff);
}

// Repeat a journey after a gate change and a long stop. Replay restores
// the original timetable in the same action that resets the Live clock.
{
  const cutoff = epoch + 600000;
  const original = liveRoute(leg, epoch + 300000, standard, false, cutoff);
  const detour = liveRoute(
    leg,
    epoch + 300000,
    stages(["cafe", 30, 1200], ["gate", 60, 0, "3F", null, "B155"]),
    false,
    cutoff,
  );
  const act = run(original);
  const start = act("begin", 0);
  act("anchor", 310, { route: detour, spent: 310, hold: true });
  const missed = act("tick", 1000);
  assert.equal(missed.clock, cutoff);
  assert.equal(missed.spent, 310);
  assert.equal(missed.duration, detour.duration);
  assert.equal(missed.running, false);
  assert.deepEqual(act("begin", 1001, { route: original }), start);
  assert.equal(act("route", 1001, { route: original }).active, true);
}
// Loading a view or opening a modal never spends simulated passenger time.
// A deliberate service seek while suspended preserves accumulated delays.
{
  const act = run(liveRoute(null, epoch, standard, false));
  act("begin", 0);
  act("speed", 0, { speed: 4 });
  const start = act("suspend", 1, { value: true });
  assert.equal(start.spent, 4);
  assert.deepEqual(act("tick", 12), start);
  assert.deepEqual(act("suspend", 12, { value: false }), start);
  assert.equal(act("hold", 13).spent, 8);
  const stop = act("suspend", 15, { value: true });
  assert.equal(stop.clock, epoch + 16000);
  assert.equal(stop.holding, true);
  const hand = act("seek", 30, { seconds: 35 });
  assert.equal(hand.clock, epoch + 43000);
  assert.deepEqual(act("tick", 45), hand);
  act("suspend", 46, { value: false });
  assert.equal(act("tick", 47).spent, 35);
  const paused = act("pause", 48);
  act("suspend", 52, { value: true });
  act("suspend", 59, { value: false });
  assert.deepEqual(act("tick", 65), paused);
}
console.log(
  "Live clock, handoffs, controls, equipment, cutoff and replay passed.",
);
