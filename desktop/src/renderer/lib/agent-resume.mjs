// A query response and live packets share one per-invocation sequence. Never replay a
// delta already contained in a snapshot or accept an old invocation's late packet.
export function acceptRunPacket(run, packet) {
  if (!run) return false;
  if (!packet?.runId) return !run.reattached; // compatibility with old IPC/test clients
  if (run.runId && run.runId !== packet.runId) return false;
  if (Number.isFinite(packet.seq) && Number.isFinite(run.seq) && packet.seq <= run.seq) return false;
  if (run.reattached && packet.seq > run.seq + 1) run.needsSnapshot = true;
  run.runId = packet.runId;
  if (Number.isFinite(packet.seq)) run.seq = packet.seq;
  return true;
}

export function reattachedRun(snapshot) {
  if (!snapshot || typeof snapshot.runId !== 'string' || !Number.isFinite(snapshot.seq)) return null;
  return { ...snapshot, reattached: true, needsSnapshot: true };
}

// Polls are independent across sessions. A delayed reply must still belong to the
// same local attachment, and its content must include every delta already displayed.
export function createReattachPoller({ runs, read, onChange, onSettle }) {
  const pending = new Set();
  let disposed = false;
  async function poll(sid, run) {
    if (disposed || !run.reattached || run.settling || pending.has(sid)) return;
    pending.add(sid);
    try {
      // The first full read repairs packets lost while installing the initial
      // snapshot. A subsequent gap in the live stream needs the same treatment.
      const cursor = run.needsSnapshot ? null : { runId: run.runId, seq: run.seq };
      const snapshot = await read(sid, cursor);
      if (disposed || runs.get(sid) !== run || run.settling) return;
      if (!snapshot || snapshot.runId !== run.runId) {
        await onSettle(sid, run.runId);
        return;
      }
      const startedStopping = snapshot.stopping === true && !run.stopping;
      const updateContent = !snapshot.unchanged && (snapshot.seq > run.seq
        || (snapshot.seq === run.seq && run.needsSnapshot));
      if (updateContent) Object.assign(run, snapshot, { needsSnapshot: false });
      if (startedStopping) run.stopping = true;
      if (updateContent || startedStopping) onChange(sid, run, startedStopping);
    } catch { /* transient read failures retry on the next tick */ }
    finally { pending.delete(sid); }
  }
  return { poll, dispose() { disposed = true; } };
}
