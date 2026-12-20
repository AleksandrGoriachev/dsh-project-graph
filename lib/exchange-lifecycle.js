import { noteRun } from './runs.js';

  /** Keep the watcher's own run record truthful: it is how a silent watcher is seen. */
  export function heartbeat(ctx, state, message) {
    const list = ctx.roots();
    /* The registry may arrive after activation; the default root still names a place. */
    const root = list[0] || (typeof ctx.runtime.defaultRoot === 'string' ? ctx.runtime.defaultRoot : '');
    if (!root) return;
    noteRun(ctx.runtime, {
      root,
      node: 'exchange-watch',
      kind: 'watch',
      since: ctx.watchSince || Date.now(),
      state,
      passes: ctx.passes,
      seen: ctx.seen.size,
      lastPassAt: ctx.lastPassAt ? new Date(ctx.lastPassAt).toISOString() : null,
      /* 0339/0340: запись прогона — тот же снимок, что heartbeat и status(). */
      unwatchedBoxes: ctx.lastUnwatchedBoxes.slice(),
      addedBoxes: ctx.lastAddedBoxes.slice(),
      addedCount: ctx.lastAddedBoxes.length,
      watchedCount: ctx.lastWatchedBoxCount,
      unwatchedCount: ctx.lastUnwatchedBoxes.length,
      ...(message ? { message } : {}),
    });
  }

  /**
   * The heartbeat-only timer (0210 rework B2).
   *
   * `exchangeWatch: false` removes the fast scan timer, and the scheduler's beat
   * may be late or wedged; the plugin still owes the panel a fresh heartbeat while
   * it is active. This timer only writes the heartbeat — it does not scan and it
   * does not deliver. Its first write is its first firing: activation itself must
   * not claim a tick it did not make (and a test harness must not pollute the live
   * heartbeat file).
   *
   * @returns the interval id, or null when the heartbeat is disabled.
   */
  export function createHeartbeatTimer(ctx) {
    if (ctx.heartbeatTimer || !ctx.heartbeatFile) return ctx.heartbeatTimer;
    ctx.heartbeatTimer = ctx.setInterval(() => {
      ctx.beat(ctx.clockNow(), ctx.lastScanned);
    }, ctx.heartbeatMs);
    if (ctx.heartbeatTimer && typeof ctx.heartbeatTimer.unref === 'function') ctx.heartbeatTimer.unref();
    return ctx.heartbeatTimer;
  }

  /**
   * Slow mode (0212): plugin is active, fast scan timer off, but delivery must NOT
   * stop. Раньше здесь был «heartbeat-only» таймер — он писал живость и не сканировал,
   * из-за чего письма не доставлялись, а чек оставался зелёным (инцидент 11.11:
   * scanned застыл, workflow--62 не доставлен, structure--51/52 не дошли).
   *
   * Теперь режим медленный, но рабочий: heartbeat + скан/вручение по тому же таймеру.
   */
  export function startHeartbeat(ctx) {
    if (ctx.stopped) return () => {};
    ctx.loadSeen();
    ctx.watchSince = Date.now();
    createHeartbeatTimer(ctx);
    ctx.writeTelemetry({
      event: 'heartbeat-start',
      intervalMs: ctx.heartbeatMs,
      file: ctx.heartbeatFile,
      source: 'slow-scan',
    });
    ctx.beat(ctx.clockNow(), ctx.lastScanned);
    const id = ctx.setInterval(() => {
      ctx.tick()
        .then(() => ctx.beat(ctx.clockNow(), ctx.lastScanned))
        .catch((error) => {
          ctx.writeTelemetry({ event: 'tick-error', message: error && error.message ? error.message : String(error) });
        });
    }, ctx.heartbeatMs);
    if (id && typeof id.unref === 'function') id.unref();
    return () => {
      ctx.stopped = true;
      if (ctx.heartbeatTimer) ctx.clearInterval(ctx.heartbeatTimer);
      ctx.heartbeatTimer = null;
    };
  }

  /** Start the timer; returns the disposer the host calls on unload. */
  export function start(ctx) {
    if (ctx.timer || ctx.stopped) return () => {};
    ctx.loadSeen();
    ctx.watchSince = Date.now();
    ctx.writeTelemetry({
      event: 'start',
      tickMs: ctx.tickMs,
      backlogMs: ctx.backlogMs,
      wakeSpawn: ctx.spawnWhenAsleep,
      /* Источник решения (0150): config|env|profile|default — видно, почему так. */
      wakeSource: ctx.wakeSource,
      roots: ctx.roots().length,
      participants: Object.keys(ctx.runtime.participants || {}).length,
    });
    heartbeat(ctx, 'running');
    /* Старт — это скан и вручение, а не только запись «я жив» (0210, п. 3). */
    ctx.beat(ctx.clockNow(), ctx.lastScanned);
    const id = ctx.setInterval(() => {
      ctx.tick()
        .then(() => {
          if (ctx.passes % 15 === 1) heartbeat(ctx, 'running');
        })
        .catch((error) => {
          ctx.lastError = error && error.message ? error.message : String(error);
          ctx.warn('обмен: проход не удался: ' + ctx.lastError);
          ctx.writeTelemetry({ event: 'error', passes: ctx.passes, message: ctx.lastError, stack: String(error && error.stack || '').split('\n').slice(0, 3) });
          heartbeat(ctx, 'error', 'проход не удался: ' + ctx.lastError);
        });
    }, ctx.tickMs);
    if (typeof id.unref === 'function') id.unref();
    ctx.timer = id;
    /*
     * Отдельный таймер heartbeat: «не реже раза в минуту» не должно зависеть от
     * tickMs стенда и от того, успел ли закончиться проход. Он не сканирует —
     * сканирует основной таймер; он доказывает, что сторож ещё жив.
     */
    createHeartbeatTimer(ctx);
    ctx.tick()
      .then(() => {
        heartbeat(ctx, 'running');
      })
      .catch((error) => {
        ctx.lastError = error && error.message ? error.message : String(error);
        ctx.warn('обмен: первый проход не удался: ' + ctx.lastError);
        heartbeat(ctx, 'error', 'первый проход не удался: ' + ctx.lastError);
      });
    return () => {
      ctx.stopped = true;
      if (ctx.timer) ctx.clearInterval(ctx.timer);
      ctx.timer = null;
      if (ctx.heartbeatTimer) ctx.clearInterval(ctx.heartbeatTimer);
      ctx.heartbeatTimer = null;
    };
  }
