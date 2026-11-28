"use strict";
function physicalAuditSupplement(world, checkpoint, minimum = 28200) {
  function inspect(graph, collect) {
    const node = ref => graph.nodes[ref[1]];
    const field = (ref, key) => node(ref)[1].find(pair => pair[0] === key)?.[1];
    const summary = {}, transitions = [];
    let omittedTransitions = 0;
    for (const name of ["histories", "moduleHistories"]) {
      const rows = [], map = node(field(graph.root, name));
      for (const [id, ref] of map[1]) {
        const history = node(ref)[1];
        let previousTime, previousAlive;
        if (collect) for (const point of history) {
          const time = field(point, "time"), alive = field(point, "alive");
          if (previousTime !== undefined && previousAlive !== alive && world.engagement.originTime + time >= minimum) {
            const transition = { id, channel: name, alive,
              sourceLocalEpoch: time, firstChangedSampleAt: world.engagement.originTime + time,
              previousSampleAt: world.engagement.originTime + previousTime,
              note: "Stored physical-history transition, not a retained event receipt or attributed cause." };
            if (transitions.length < 1000) transitions.push(transition); else omittedTransitions++;
          }
          previousTime = time; previousAlive = alive;
        }
        rows.push({ id, entries: history.length,
          firstLocalEpoch: history.length ? field(history[0], "time") : null,
          lastLocalEpoch: history.length ? field(history.at(-1), "time") : null });
      }
      summary[name] = { channels: rows.length, storedEntries: rows.reduce((sum, row) => sum + row.entries, 0), rows };
    }
    return { summary, transitions, omittedTransitions };
  }
  return { note: "Boundary events are a rolling500-entry log and may omit earlier turn events. These exact stored-history sample epochs supplement, not replace, missing receipts. Entry counts are NOT unique heap identities.",
    early: inspect(world.engagement.runnerCheckpoint.runner.state, false).summary,
    accepted: inspect(checkpoint.runner.state, true),
    acceptedAt: checkpoint.time,
    captureReceipts: world.ships.flatMap(ship => (ship.captureReceipts || []).filter(receipt =>
      receipt.at >= minimum && receipt.at <= checkpoint.time).map(receipt => ({ shipId: ship.id, side: ship.side, ...receipt }))),
    extracted: (world.relics || [world.relic]).filter(relic => relic?.extractedAt >= minimum && relic.extractedAt <= checkpoint.time).map(relic =>
      ({ id: relic.id, extractedAt: relic.extractedAt, extractedBy: relic.extractedBy })),
    currentLogEntries: world.events.length };
}
module.exports = { physicalAuditSupplement };
