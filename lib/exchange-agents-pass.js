import path from 'node:path';
import { presenceAsPick, presenceLiveCheck, presenceTarget } from './exchange-presence.js';

  /** Live agents as the host reports them; a missing service is an empty list. */
  export function liveAgents(ctx) {
    let service;
    try {
      service = ctx.getAgents();
    } catch {
      return [];
    }
    if (!service) return [];
    try {
      const list = typeof service.roots === 'function' ? service.roots() : (typeof service.list === 'function' ? service.list() : []);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  /**
   * Presence-first address of one addressee workspace (задания 0292/0293).
   *
   * A fresh presence record names the session the letter belongs to, AHEAD of the
   * old `handle → last-active → binding` scheme. The letter's OWN declared box is
   * consulted exclusively (0293, R2): a session announced in another folder is not
   * this addressee, even when that folder's box is physically the addressee's own
   * coordination. The 0292 root form decides only when the letter has no DECLARED
   * box (the legacy portal beside the workspaces). A foreign or outdated record is
   * ignored.
   */
  export function presencePick(ctx, root, workspace, agentsList, atMs, box) {
    const isLive = presenceLiveCheck(agentsList);
    const aliases = [path.basename(root)];
    const presence = box
      ? presenceTarget({ box, workspace, aliases, now: atMs, isLive })
      : presenceTarget({
        root,
        workspace,
        aliases,
        now: atMs,
        isLive,
      });
    return presenceAsPick(agentsList, presence);
  }

  /**
   * Start an agent of the addressee workspace with the message as its prompt.
   *
   * This is what "wake" means for a workspace whose session is asleep: a live agent is
   * not there to receive a message, so the message becomes a task and the node is run
   * in the addressee's own folder.
   *
   * @returns `{ childId }` on acceptance; throws with a readable reason otherwise.
   */
  export async function spawnAddressee(ctx, target, text, sessionId) {
    const subagents = ctx.getSubagents();
    if (!subagents || typeof subagents.startActivation !== 'function') {
      throw new Error('служба subagents недоступна — поднять адресата нечем');
    }
    const parent = (() => {
      try {
        return ctx.getParent(target);
      } catch {
        return null;
      }
    })();
    if (!parent || !parent.id) {
      throw new Error('нет живого агента-родителя для запуска в этом воркспейсе');
    }
    let maxDepth;
    if (typeof subagents.resolveMaxDepth === 'function') maxDepth = subagents.resolveMaxDepth(undefined);
    /*
     * The host calls `signal.throwIfAborted()` on start-up: without a signal the run
     * dies with "Cannot read properties of undefined (reading 'throwIfAborted')" —
     * exactly what the first live attempt showed. The scheduler has always passed one;
     * the wake must too.
     */
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const signal = controller ? controller.signal : undefined;
    /*
     * `childId` turns the activation into a CONTINUATION of that session (the host
     * resumes it instead of creating a new one). Without it we would give birth to a
     * stranger that merely sits in the addressee's folder and answers in its name —
     * exactly the fake exchange found on 2026-11-01: the "workflow" acks were written by
     * an agent of our own workspace, while their real session never got anything.
     */
    const base = {
      provider: ctx.providerName,
      label: 'exchange:' + path.basename(target),
      parent, /* 0434: хост читает родителя из spec.parent; request.parent — старый путь. */
      request: {
        cwd: target, prompt: [{ type: 'text', text }],
        parent,
        ...(maxDepth !== undefined ? { maxDepth } : {}),
        ...(signal ? { signal } : {}),
      },
      ...(signal ? { signal } : {}),
      delivery: 'caller',
    };
    let activation;
    let resumed = false;
    try {
      activation = await subagents.startActivation(sessionId ? { ...base, childId: sessionId } : base);
      resumed = Boolean(sessionId);
    } catch (error) {
      /*
       * A top-level session id is not a subagent id: the host answers
       * 'subagent "<id>" already exists' and the letter would loop on the same error
       * (live 2026-11-01, probe --35). Resuming by that id is not supported here, so
       * fall back to a fresh activation of the addressee workspace instead of dropping
       * the letter. The record then says 'spawn', not 'resume' — honestly.
       */
      const text = String((error && error.message) || error);
      if (!sessionId || !/already exists/iu.test(text)) throw error;
      activation = await subagents.startActivation(base);
      resumed = false;
    }
    return {
      childId: activation && activation.childId ? String(activation.childId) : '',
      resumed,
    };
  }
