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
  for (const value of ["Current 30-day cycle", "Alex", "Portal", "2h 15m gaming", "0m"]) {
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

test("voice and games share five spots ordered by VIP, count and time", async t => {
  const labels = capture(t);
  function row(display, count, minutes, hasVip = false) {
    return { display, count, minutes, hasVip, memberNames: ["Alex"], timeStr: minutes + "m" };
  }
  await decode(await renderLiveActivity({ totalActive: 12, sections: [
    { key: "playing", title: "Playing", rows: [
      row("Solo", 1, 80), row("Squad", 4, 5), row("Duo", 2, 20), row("VIP game", 1, 2, true),
    ] },
    { key: "voice", title: "Voice", rows: [row("Lobby", 3, 40), row("Music", 2, 30)] },
    { key: "watching", title: "Watching", rows: [row("Film", 8, 60)] },
  ] }));
  const order = ["VIP game", "Squad", "Lobby", "Music", "Duo", "ALSO HAPPENING", "Solo", "Film"];
  assert.deepEqual(labels.filter(s => order.includes(s)), order);
  for (const value of ["12 active now", "Combined time", "Longest session", "PLAYING · VIP"]) {
    assert.ok(labels.includes(value), value);
  }
});

test("secondary activities remain visible without games or voice", async t => {
  const labels = capture(t);
  await decode(await renderLiveActivity({ totalActive: 1, sections: [
    { key: "listening", title: "Listening", rows: [
      { display: "Spotify", count: 1, memberNames: ["Alex"], timeStr: "3m" },
    ] },
  ] }));
  assert.ok(labels.includes("Spotify"));
  assert.ok(!labels.includes("No active sessions right now."));
});

test("empty boards still return readable JPEGs", async t => {
  const labels = capture(t);
  await decode(await renderUsersDefault({ members: [] }));
  await decode(await renderLiveActivity({ sections: [] }));
  assert.ok(labels.includes("No activity recorded this cycle."));
  assert.ok(labels.includes("No active sessions right now."));
});

test("game rankings follow the last voice row only when games have time", async t => {
  const labels = capture(t);
  const members = Array.from({ length: 15 }, (_, i) => ({
    displayName: "Player " + i, voiceMinutes: 30, gameMinutes: 0,
  }));
  const voice = await decode(await renderUsersDefault({ members }));
  assert.ok(!labels.includes("Game rankings"));
  labels.length = 0;
  const games = Array.from({ length: 16 }, (_, i) => ({ name: "Game " + (i + 1), minutes: 135 - i }));
  const combined = await decode(await renderUsersDefault({ members, games }));
  assert.ok(combined.height > voice.height);
  assert.ok(labels.indexOf("Game rankings") > labels.indexOf("Player 14"));
  for (let rank = 1; rank <= 5; rank++) {
    assert.equal(labels.filter(label => label === "#" + rank).length, 2);
  }
  assert.ok(labels.indexOf("Game 5") < labels.indexOf("COMBINED PLAYTIME"));
  assert.ok(labels.indexOf("Game 6") > labels.indexOf("COMBINED PLAYTIME"));
  assert.deepEqual(labels.slice(-3), ["15", "Game 15", "2h 1m"]);
  assert.ok(!labels.includes("Game 16"));
});
