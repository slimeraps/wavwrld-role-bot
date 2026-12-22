const test = require("node:test");
const assert = require("node:assert/strict");
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const { renderLiveActivity, renderUsersDefault } = require("../src/stats-image");

// Observe the text sent to Skia while still encoding and decoding real images.
function capture(t) {
  const proto = Object.getPrototypeOf(createCanvas(1, 1).getContext("2d"));
  const draw = proto.fillText;
  const labels = [];
  t.mock.method(proto, "fillText", function (text, ...args) {
    labels.push(text);
    return draw.call(this, text, ...args);
  });
  return labels;
}

async function decode(buffer) {
  assert.equal(buffer.readUInt16BE(), 0xffd8);
  return loadImage(buffer);
}

test("rankings show total game time separately from the most played game", async t => {
  const labels = capture(t);
  await decode(await renderUsersDefault({ members: [{
    displayName: "Alex", voiceMinutes: 0, gameMinutes: 135,
    topGame: { key: "Portal", minutes: 80 },
  }] }));
  for (const value of ["Current 30-day cycle", "Alex", "Portal", "2h 15m", "0m"]) {
    assert.ok(labels.includes(value), value);
  }
  assert.ok(!labels.includes("1h 20m"));
});

test("rankings cap at 15 and fit long names without hiding time", async t => {
  const labels = capture(t);
  const members = Array.from({ length: 16 }, (_, i) => ({
    displayName: i ? "Player " + i : "W".repeat(80), voiceMinutes: 60 - i, gameMinutes: 0,
  }));
  await decode(await renderUsersDefault({ members }));
  assert.ok(labels.some(s => s.endsWith("…")));
  assert.ok(labels.includes("Player 14") && labels.includes("46m"));
  assert.ok(!labels.includes("Player 15"));
});

test("live view preserves snapshot order, extra rows and distinct timer meanings", async t => {
  const labels = capture(t);
  const rows = Array.from({ length: 6 }, (_, i) => ({
    display: "Game " + i, memberNames: ["Alex"], avatars: [null], timeStr: (i + 1) + "m",
  }));
  await decode(await renderLiveActivity({ totalActive: 1, sections: [
    { key: "playing", title: "Playing", rows },
    { key: "voice", title: "Voice", rows: [{ ...rows[0], display: "Lobby" }] },
    { key: "watching", title: "Watching", rows: [{ ...rows[0], display: "Film" }] },
  ] }));
  for (const value of ["1 active now", "Combined player time", "Longest session", "Film", "Game 5", "Alex", "Lobby"]) {
    assert.ok(labels.includes(value), value);
  }
  assert.ok(labels.indexOf("Lobby") < labels.indexOf("Game 0"));
  assert.ok(labels.indexOf("Game 0") < labels.indexOf("Game 5"));
});

test("empty boards still return readable JPEGs", async t => {
  const labels = capture(t);
  await decode(await renderUsersDefault({ members: [] }));
  await decode(await renderLiveActivity({ sections: [] }));
  assert.ok(labels.includes("No activity recorded this cycle."));
  assert.ok(labels.includes("No active sessions right now."));
});
