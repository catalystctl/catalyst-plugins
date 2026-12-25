/**
 * Rust Admin — backend entry.
 *
 * Transport: Rust WebRCON over WebSocket (persistent per-server connection,
 * live console/chat capture, validated commands with real responses).
 * Every mutation requires the per-server opt-in and one of
 * console.write / server.write / admin.write; reads require a matching read
 * (or write) permission. RCON secrets are write-only and never returned.
 */

import {
  buildBan,
  buildCvar,
  buildEnvTime,
  buildKick,
  buildMute,
  buildOxideGrant,
  buildOxideGroup,
  buildOxideLoad,
  buildOxideReload,
  buildOxideShow,
  buildOxideUnload,
  buildOxideUserGroup,
  buildProgressTime,
  buildRestart,
  buildSave,
  buildSay,
  buildTaskCommand,
  buildUnban,
  buildWeather,
  buildWriteCfg,
  firstToken,
  normalizeBoolean,
  normalizeDays,
  normalizeOxideTarget,
  normalizePluginName,
  normalizeRestartSeconds,
  normalizeSteamId,
  normalizeTaskInput,
  validateCommand,
} from './commands.js';
import { parseOxidePluginsResponse, parseOxideShow, parseOxideVersion, parsePlayerList, parseServerInfo, parseBanList, isNotFound } from './parsers.js';
import { resolveRconTarget, sourceLabel } from './detect.js';
import { createRconManager, probeRcon } from './rcon.js';
import {
  MAX_AUDIT_PER_SERVER,
  actionsToCsv,
  applyActionFilters,
  distinctActors,
  overRetentionOldestFirst,
  paginateActions,
} from './audit.js';

const CFG_CACHE_TTL_MS = 10_000;
const MAX_TASKS_PER_SERVER = 50;
const MAX_OUTPUT_CHARS = 60_000;
const JSON_COMMANDS = new Set(['serverinfo', 'playerlist']);
const MAX_ACTION_HISTORY = 1000;

// Module-level state (one plugin instance per process).
let liveCtx = null;
let manager = null;
let active = false;
const cfgCache = new Map();
const runningTaskIds = new Set();

function getUserId(ctx, request) {
  try {
    return ctx.getUserId?.(request) ?? request?.user?.userId ?? request?.user?.id ?? null;
  } catch {
    return null;
  }
}

/** Best-effort realtime broadcast over the panel WebSocket gateway. */
function broadcast(ctx, event, data) {
  const target = ctx ?? liveCtx;
  if (!target) return;
  try {
    target.sendWebSocketMessage?.('*', {
      type: `plugin:rust-admin:${event}`,
      data: data ?? {},
    });
  } catch (err) {
    target.logger?.debug?.({ err: err?.message, event }, 'Rust Admin WS broadcast failed');
  }
}

/** Broadcast the generic changed envelope tabs subscribe to for refetch. */
function notifyChanged(ctx, serverId, kinds) {
  const list = (Array.isArray(kinds) ? kinds : [kinds]).filter(Boolean);
  if (!serverId || list.length === 0) return;
  broadcast(ctx, 'changed', { serverId, kinds: list, ts: new Date().toISOString() });
}

/**
 * Emit the manifest-typed backend event (for other plugins) and the matching
 * WebSocket broadcast, plus the generic changed envelope.
 */
function publish(ctx, serverId, typedEvent, wsEvent, data, changedKinds) {
  try {
    ctx.emitTyped?.(typedEvent, data);
  } catch (err) {
    ctx.logger?.debug?.({ err: err?.message, typedEvent }, 'Rust Admin typed emit failed');
  }
  broadcast(ctx, wsEvent, data);
  notifyChanged(ctx, serverId, changedKinds);
}

/** Read a bounded integer from the manifest config (`ctx.getConfig`). */
function configNumber(ctx, key, fallback, min, max) {
  try {
    const raw = ctx?.getConfig?.(key);
    if (raw === undefined || raw === null || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  } catch {
    return fallback;
  }
}

function ensureManager() {
  if (!manager) {
    manager = createRconManager({
      commandTimeoutMs: configNumber(liveCtx, 'rconTimeoutMs', 10_000, 1000, 60_000),
      maxConsoleLines: configNumber(liveCtx, 'consoleBufferLines', 400, 50, 5000),
      maxChatMessages: configNumber(liveCtx, 'chatBufferMessages', 200, 20, 2000),
      onEvent: (ev) => {
        if (ev.type === 'line') {
          broadcast(liveCtx, 'console', { serverId: ev.serverId, line: ev.line, ts: ev.ts });
        } else if (ev.type === 'chat') {
          broadcast(liveCtx, 'chat', { serverId: ev.serverId, chat: ev.chat });
        } else if (ev.type === 'status') {
          broadcast(liveCtx, 'connection', { serverId: ev.serverId, connection: ev.state });
        }
      },
    });
  }
  return manager;
}

function bad(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function upstreamError(err) {
  const e = err instanceof Error ? err : new Error(String(err || 'сервер вернул некорректный ответ'));
  if (!e.statusCode) e.statusCode = 502;
  return e;
}

function sendError(reply, err) {
  if (reply?.sent) return reply;
  const status = Number.isInteger(err?.statusCode) ? err.statusCode : 400;
  return reply.status(status).send({ success: false, error: err?.message || 'ошибка запроса' });
}

/** Wrap a route handler so thrown errors become the standard error envelope. */
function wrap(handler) {
  return async (request, reply) => {
    try {
      return await handler(request, reply);
    } catch (err) {
      return sendError(reply, err);
    }
  };
}

async function loadServer(ctx, serverId) {
  const server = await ctx.db.servers.findUnique({
    where: { id: serverId },
    select: {
      id: true,
      name: true,
      uuid: true,
      status: true,
      nodeId: true,
      primaryPort: true,
      primaryIp: true,
      suspendedAt: true,
      environment: true,
      startupCommand: true,
    },
  });
  if (!server) throw bad('сервер не найден', 404);
  if (server.suspendedAt) throw bad('сервер приостановлен', 403);
  return server;
}

function publicServer(server) {
  return {
    id: server.id,
    name: server.name,
    uuid: server.uuid,
    status: server.status,
    nodeId: server.nodeId,
    primaryIp: server.primaryIp ?? null,
    primaryPort: server.primaryPort ?? null,
  };
}

async function getSettings(ctx, serverId) {
  const doc = await ctx.collection('rust_settings').findOne({ serverId });
  return {
    serverId,
    // Per-server opt-in: nothing is managed until an admin enables the tab.
    enabled: doc?.enabled ?? false,
    rconHost: doc?.rconHost ?? '',
    rconPort: doc?.rconPort ?? 0,
    // Write-only secret: callers learn only whether one is stored.
    rconConfigured: Boolean(doc?.rconPassword),
  };
}

async function getRconSecret(ctx, serverId) {
  const doc = await ctx.collection('rust_settings').findOne({ serverId });
  return typeof doc?.rconPassword === 'string' ? doc.rconPassword : '';
}

/** Accept mutating calls only for servers explicitly opted in. */
function requireServerEnabled(settings, reply) {
  if (settings?.enabled) return true;
  reply.status(403).send({
    success: false,
    error: 'Rust Admin не включён для этого сервера — включите его в настройках вкладки',
  });
  return false;
}

/**
 * Resolve the effective RCON target. Password precedence: manual setting,
 * startup command (+rcon.password), environment (RCON_PASS/RCON_PASSWORD),
 * server.cfg/rustserver.cfg via the file tunnel. Only the backend transport
 * sees the secret.
 */
async function resolveRcon(ctx, server, settings, { skipCache = false } = {}) {
  const manualPresent = Boolean(settings.rconPassword);
  const useCache = !skipCache && !manualPresent;
  const cacheKey = `${server.id}:${server.uuid}:${settings.rconHost || ''}:${settings.rconPort || 0}:${(server.startupCommand || '').length}:${server.primaryIp || ''}`;
  if (useCache) {
    const hit = cfgCache.get(cacheKey);
    if (hit && Date.now() - hit.at < CFG_CACHE_TTL_MS) return hit.result;
  }

  let readFile = null;
  if (ctx.fileTunnel?.queueRequest) {
    readFile = async (path) => {
      const res = await ctx.fileTunnel.queueRequest(server.nodeId, 'download', server.uuid, path);
      if (res?.success && res.body) {
        return Buffer.isBuffer(res.body) ? res.body.toString('utf8') : String(res.body);
      }
      return null;
    };
  }

  let result;
  try {
    result = await resolveRconTarget(server, settings, { readFile });
  } catch (err) {
    result = { available: false, reason: err?.message || 'не удалось определить параметры RCON' };
  }

  if (useCache) {
    if (cfgCache.size > 200) cfgCache.clear();
    cfgCache.set(cacheKey, { at: Date.now(), result });
  }
  return result;
}

/**
 * Resolve the target, open/reuse the persistent connection and send one
 * command. Returns `{ command, output, target }`.
 */
async function sendRcon(ctx, server, settings, command, { expectJson = false, timeoutMs, connectTimeoutMs = 8_000 } = {}) {
  const effectiveTimeout = Number.isFinite(timeoutMs)
    ? Number(timeoutMs)
    : configNumber(ctx, 'rconTimeoutMs', 10_000, 1000, 60_000);
  // The manual RCON password is write-only and never part of the public
  // settings object, so load it here right before resolving the target.
  const secret = await getRconSecret(ctx, server.id);
  const resolved = await resolveRcon(ctx, server, { ...settings, rconPassword: secret });
  if (!resolved.available) {
    const err = new Error(resolved.reason || 'RCON недоступен');
    err.statusCode = 400;
    throw err;
  }
  const target = resolved.target;
  const mgr = ensureManager();
  try {
    mgr.ensure(server.id, target);
  } catch (err) {
    throw upstreamError(err);
  }
  try {
    await mgr.whenConnected(server.id, connectTimeoutMs);
  } catch (err) {
    const e = new Error(err?.message || 'не удалось подключиться к RCON');
    e.statusCode = /таймаут/i.test(e.message) ? 504 : 502;
    throw e;
  }
  try {
    const output = await mgr.command(server.id, command, { expectJson, timeoutMs: effectiveTimeout });
    return { command, output: output == null ? '' : String(output), target };
  } catch (err) {
    const e = new Error(err?.message || 'ошибка RCON');
    e.statusCode = /таймаут/i.test(e.message) ? 504 : 502;
    throw e;
  }
}

function transportView(resolved, connection) {
  if (!resolved.available) {
    return {
      available: false,
      reason: resolved.reason || 'RCON недоступен',
      source: null,
      sourceLabel: null,
      host: null,
      port: null,
      portSource: null,
      portSourceLabel: null,
      cfgPath: null,
      connection,
    };
  }
  const t = resolved.target;
  return {
    available: true,
    reason: null,
    source: t.source,
    sourceLabel: sourceLabel(t.source),
    host: t.host,
    port: t.port,
    portSource: t.portSource,
    portSourceLabel: sourceLabel(t.portSource),
    cfgPath: t.cfgPath ?? null,
    connection,
  };
}

// ── Audit helpers ──────────────────────────────────────────────────────────

async function actorName(ctx, userId) {
  if (!userId) return null;
  try {
    const user = await ctx.db.users.findUnique({
      where: { id: userId },
      select: { username: true, name: true },
    });
    return user?.username || user?.name || null;
  } catch {
    return null;
  }
}

async function recordAction(ctx, { serverId, action, command, target = null, detail = null, createdBy = null, transport = null }) {
  try {
    let createdByName = null;
    try {
      createdByName = createdBy ? await actorName(ctx, createdBy) : null;
    } catch {
      createdByName = null;
    }
    await ctx.collection('rust_actions').insert({
      id: `act_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      serverId,
      action,
      command: String(command ?? '').slice(0, 1024),
      target: target != null ? String(target).slice(0, 128) : null,
      detail: [detail, transport ? `через ${transport}` : null].filter(Boolean).join(' ').slice(0, 512) || null,
      createdBy,
      createdByName,
      createdAt: new Date().toISOString(),
    });
    // Bound the audit log: prune oldest entries beyond the retention cap.
    try {
      const all = await ctx.collection('rust_actions').find({ serverId });
      for (const old of overRetentionOldestFirst(all, MAX_AUDIT_PER_SERVER)) {
        if (old?._id) await ctx.collection('rust_actions').delete({ _id: old._id });
      }
    } catch (err) {
      ctx.logger?.debug?.({ err: err?.message, serverId }, 'Rust Admin audit retention prune failed');
    }
  } catch (err) {
    ctx.logger?.warn?.({ err: err?.message, serverId, action }, 'Не удалось записать действие в журнал аудита');
  }
}

/** Attach display names to audit docs missing them (renamed/deleted users). */
async function backfillActorNames(ctx, docs) {
  const ids = [...new Set(
    (Array.isArray(docs) ? docs : [])
      .filter((d) => d?.createdBy && !d.createdByName)
      .map((d) => d.createdBy),
  )];
  if (ids.length === 0) return docs;
  try {
    const users = await ctx.db.users.findMany({
      where: { id: { in: ids } },
      select: { id: true, username: true, name: true },
    });
    const names = new Map((users || []).map((u) => [u.id, u.username || u.name || u.id]));
    return docs.map((d) => (
      d?.createdBy && !d.createdByName && names.has(d.createdBy)
        ? { ...d, createdByName: names.get(d.createdBy) }
        : d
    ));
  } catch {
    return docs;
  }
}

// ── Task helpers ───────────────────────────────────────────────────────────

function serializeTask(doc) {
  return {
    id: doc.id,
    serverId: doc.serverId,
    name: doc.name,
    cron: doc.cron,
    action: doc.action,
    message: doc.message ?? null,
    seconds: doc.seconds ?? null,
    enabled: doc.enabled !== false,
    createdBy: doc.createdBy ?? null,
    createdByName: doc.createdByName ?? null,
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
    lastRunAt: doc.lastRunAt ?? null,
    lastResult: doc.lastResult ?? null,
    lastStatus: doc.lastStatus ?? null,
  };
}

function describeTaskAction(task) {
  switch (task.action) {
    case 'say': return `сообщение в чат: ${task.message}`;
    case 'save': return 'сохранить мир (server.save)';
    case 'writecfg': return 'записать конфиг (server.writecfg)';
    case 'restart': return `перезапуск сервера через ${task.seconds ?? 10} с`;
    case 'oxide_reload': return 'перезагрузить все плагины Oxide';
    default: return String(task.action || '');
  }
}

function makeTaskId() {
  return `task_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function registerCron(ctx, cron) {
  if (typeof ctx.scheduleTask !== 'function') {
    throw new Error('планировщик задач недоступен в этой версии панели');
  }
  ctx.scheduleTask(cron, async () => {
    if (!active) return;
    await runTasksForCron(ctx, cron);
  });
}

async function loadTasks(ctx, serverId) {
  const docs = await ctx.collection('rust_tasks').find({ serverId }, { sort: { createdAt: 1 } });
  return Array.isArray(docs) ? docs : [];
}

/**
 * Execute one stored task now. Updates lastRunAt/lastResult, writes an audit
 * entry and broadcasts. Throws on failure after recording the failure.
 */
async function executeTask(ctx, task, { trigger = 'schedule', userId = null } = {}) {
  const taskId = task.id ?? task._id;
  const startedAt = new Date().toISOString();
  let sent = null;
  let output = null;
  let error = null;

  try {
    const server = await loadServer(ctx, task.serverId);
    const settings = await getSettings(ctx, task.serverId);
    if (!settings.enabled) throw new Error('Rust Admin не включён для этого сервера');
    sent = buildTaskCommand(task);
    const res = await sendRcon(ctx, server, settings, sent, { timeoutMs: 15_000 });
    output = res.output == null ? '' : String(res.output);
  } catch (err) {
    error = err?.message || 'ошибка выполнения задачи';
  }

  const finishedAt = new Date().toISOString();
  const compact = String(output ?? '').replace(/\s+/g, ' ').trim();
  const summary = (error ? `ошибка: ${error}` : compact || 'выполнено').slice(0, 300);
  try {
    await ctx.collection('rust_tasks').update(
      { id: taskId },
      {
        $set: {
          lastRunAt: finishedAt,
          lastResult: summary,
          lastStatus: error ? 'error' : 'ok',
          updatedAt: new Date().toISOString(),
        },
      },
    );
  } catch (err) {
    ctx.logger?.debug?.({ err: err?.message, taskId }, 'Не удалось сохранить результат задачи');
  }

  await recordAction(ctx, {
    serverId: task.serverId,
    action: 'task-run',
    command: sent || String(task.action || 'task'),
    target: task.name || taskId,
    detail: `[${trigger === 'schedule' ? 'по расписанию' : 'вручную'}] ${summary}`,
    createdBy: userId,
    transport: sent ? 'rcon' : null,
  });
  notifyChanged(ctx, task.serverId, ['actions', 'tasks']);

  if (error) {
    const e = new Error(error);
    e.statusCode = 502;
    throw e;
  }
  return { sent, output: output ?? '', summary, ranAt: finishedAt, startedAt };
}

async function runTasksForCron(ctx, cron) {
  let tasks = [];
  try {
    tasks = await ctx.collection('rust_tasks').find({ cron, enabled: true });
  } catch (err) {
    ctx.logger?.warn?.({ err: err?.message, cron }, 'Не удалось загрузить задачи по расписанию');
    return;
  }
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || task.enabled === false) continue;
    const id = task.id ?? task._id;
    if (!id || runningTaskIds.has(id)) continue;
    runningTaskIds.add(id);
    try {
      await executeTask(ctx, task, { trigger: 'schedule', userId: null });
    } catch (err) {
      ctx.logger?.warn?.({ err: err?.message, taskId: id, name: task.name }, 'Задача по расписанию завершилась с ошибкой');
    } finally {
      runningTaskIds.delete(id);
    }
  }
}

/** (Re)register every distinct cron expression used by enabled tasks. */
async function refreshSchedules(ctx) {
  if (!active) return;
  let docs = [];
  try {
    docs = await ctx.collection('rust_tasks').find({ enabled: true });
  } catch (err) {
    ctx.logger?.warn?.({ err: err?.message }, 'Не удалось загрузить задачи для планировщика');
    return;
  }
  const crons = [...new Set((Array.isArray(docs) ? docs : [])
    .filter((t) => t && t.enabled !== false && t.cron)
    .map((t) => String(t.cron)))];
  for (const cron of crons) {
    try {
      registerCron(ctx, cron);
    } catch (err) {
      ctx.logger?.warn?.({ err: err?.message, cron }, 'Не удалось зарегистрировать cron-задачу');
    }
  }
}

// ── Plugin lifecycle ───────────────────────────────────────────────────────

const plugin = {
  async onLoad(ctx) {
    liveCtx = ctx;
    cfgCache.clear();
    ensureManager();
    ctx.logger.info('Rust Admin plugin loaded');
    const mgr = manager;

    const requireWrite = (...extra) =>
      ctx.requirePermission?.('console.write', 'server.write', 'admin.write', ...extra) ??
      ((req, reply, done) => done?.());
    const requireRead = (...extra) =>
      ctx.requirePermission?.('console.read', 'console.write', 'server.read', 'server.write', 'admin.read', 'admin.write', ...extra) ??
      ((req, reply, done) => done?.());

    // ── Server meta / settings / transport ─────────────────────────────────

    // Server info + effective settings + counts for the tab header.
    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/info',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const safeCount = (name, filter) => ctx.collection(name).count(filter).catch(() => 0);
        const [actionCount, taskCount] = await Promise.all([
          safeCount('rust_actions', { serverId: server.id }),
          safeCount('rust_tasks', { serverId: server.id }),
        ]);
        return {
          success: true,
          server: publicServer(server),
          settings,
          connection: mgr.getState(server.id),
          actionCount,
          taskCount,
        };
      }),
    });

    // Per-server settings. The RCON password is write-only: GET reports
    // rconConfigured, never the secret.
    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/settings',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        await loadServer(ctx, request.params.id);
        return { success: true, settings: await getSettings(ctx, request.params.id) };
      }),
    });

    ctx.registerRoute({
      method: 'PUT',
      url: '/servers/:id/settings',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const body = request.body && typeof request.body === 'object' ? request.body : {};
        const patch = {};

        if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled);
        if (body.rconHost !== undefined) {
          const host = String(body.rconHost ?? '').trim();
          if (host.length > 253 || /[\s/?#@]/.test(host)) {
            return reply.status(400).send({
              success: false,
              error: 'некорректный адрес RCON (укажите IP или домен без протокола, пути и пробелов)',
            });
          }
          patch.rconHost = host;
        }
        if (body.rconPort !== undefined) {
          const raw = body.rconPort;
          if (raw === '' || raw === null || raw === 0 || raw === '0') {
            patch.rconPort = 0;
          } else {
            const port = Number(raw);
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
              return reply.status(400).send({ success: false, error: 'порт RCON должен быть от 1 до 65535' });
            }
            patch.rconPort = port;
          }
        }

        const passwordSpecified = body.rconPassword !== undefined;
        if (passwordSpecified) {
          if (typeof body.rconPassword !== 'string' || body.rconPassword.length > 128 || /[\r\n\0]/.test(body.rconPassword)) {
            return reply.status(400).send({ success: false, error: 'некорректный пароль RCON (строка до 128 символов)' });
          }
        }
        const patchKeys = Object.keys(patch);
        if (patchKeys.length === 0 && !passwordSpecified) {
          return reply.status(400).send({ success: false, error: 'нечего сохранять' });
        }

        const col = ctx.collection('rust_settings');
        const existing = await col.findOne({ serverId: server.id });
        const now = new Date().toISOString();
        if (existing) {
          const update = { $set: { ...patch, updatedAt: now } };
          if (passwordSpecified) {
            if (body.rconPassword) update.$set.rconPassword = body.rconPassword;
            else update.$unset = { rconPassword: '' };
          }
          await col.update({ serverId: server.id }, update);
        } else {
          const doc = { serverId: server.id, enabled: false, rconHost: '', rconPort: 0, ...patch, updatedAt: now };
          if (passwordSpecified && body.rconPassword) doc.rconPassword = body.rconPassword;
          await col.insert(doc);
        }

        // Target may have changed: drop the old socket and cached detection.
        cfgCache.clear();
        try {
          mgr.disconnect(server.id, { forget: true });
        } catch (err) {
          ctx.logger.debug({ err: err?.message, serverId: server.id }, 'Rust Admin RCON disconnect failed');
        }

        const detailParts = [...patchKeys];
        if (passwordSpecified) detailParts.push(body.rconPassword ? 'rconPassword' : 'rconPasswordRemoved');
        await recordAction(ctx, {
          serverId: server.id,
          action: 'settings',
          command: 'settings',
          detail: detailParts.join(', ') || 'без изменений',
          createdBy: getUserId(ctx, request),
        });
        notifyChanged(ctx, server.id, ['actions', 'settings']);
        return { success: true, settings: await getSettings(ctx, server.id) };
      }),
    });

    // Effective transport + RCON availability (no probing here).
    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/transport',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const secret = await getRconSecret(ctx, server.id);
        const resolved = await resolveRcon(ctx, server, { ...settings, rconPassword: secret });
        return {
          success: true,
          transport: transportView(resolved, mgr.getState(server.id)),
        };
      }),
    });

    // Probe RCON with a harmless `serverinfo` on a throwaway socket, then
    // keep the managed live connection open for the tab.
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/rcon-test',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const secret = await getRconSecret(ctx, server.id);
        const resolved = await resolveRcon(ctx, server, { ...settings, rconPassword: secret }, { skipCache: true });
        if (!resolved.available) {
          return reply.status(400).send({ success: false, error: resolved.reason || 'RCON недоступен' });
        }
        const target = resolved.target;
        const started = Date.now();
        let probe;
        try {
          probe = await probeRcon({
            host: target.host,
            port: target.port,
            password: target.password,
            timeoutMs: 7000,
          });
        } catch (err) {
          const e = new Error(err?.message || 'не удалось подключиться к RCON');
          e.statusCode = /таймаут/i.test(e.message) ? 504 : 502;
          throw e;
        }
        const latencyMs = Date.now() - started;
        let parsed = null;
        try {
          parsed = parseServerInfo(probe.raw);
        } catch {
          parsed = null;
        }
        const output = parsed
          ? `Rust ${parsed.version || ''} · ${parsed.hostname || 'сервер'} · ${parsed.map || '—'} · ${parsed.players}/${parsed.maxPlayers} игроков`
          : String(probe.raw || '').split(/\r?\n/)[0].slice(0, 200) || 'OK';

        // Open the managed connection with the working target.
        try {
          mgr.ensure(server.id, target);
        } catch (err) {
          ctx.logger.debug({ err: err?.message, serverId: server.id }, 'Rust Admin live ensure after test failed');
        }

        await recordAction(ctx, {
          serverId: server.id,
          action: 'rcon-test',
          command: 'serverinfo',
          target: `${target.host}:${target.port}`,
          detail: `источник: ${sourceLabel(target.source)}`,
          transport: 'rcon',
          createdBy: getUserId(ctx, request),
        });
        notifyChanged(ctx, server.id, ['actions', 'connection']);
        return {
          success: true,
          host: target.host,
          port: target.port,
          source: target.source,
          sourceLabel: sourceLabel(target.source),
          latencyMs,
          output,
          serverInfo: parsed,
        };
      }),
    });

    // Open/keep the live console+chat WebRCON connection for this server.
    // Read-only callers may use it so viewers see live output too.
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/rcon/connect',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!settings.enabled) {
          return {
            success: true,
            available: false,
            reason: 'Rust Admin не включён для этого сервера',
            connection: mgr.getState(server.id),
          };
        }
        const secret = await getRconSecret(ctx, server.id);
        const resolved = await resolveRcon(ctx, server, { ...settings, rconPassword: secret });
        if (!resolved.available) {
          return {
            success: true,
            available: false,
            reason: resolved.reason || 'RCON недоступен',
            connection: mgr.getState(server.id),
          };
        }
        const target = resolved.target;
        mgr.ensure(server.id, target);
        return {
          success: true,
          available: true,
          reason: null,
          connection: mgr.getState(server.id),
          transport: transportView(resolved, mgr.getState(server.id)),
        };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/rcon/disconnect',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        mgr.disconnect(server.id, { forget: true });
        return { success: true, connection: mgr.getState(server.id) };
      }),
    });

    // Live console/chat ring buffer (populated while the WebRCON socket is open).
    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/console/history',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const history = mgr.getHistory(server.id);
        return {
          success: true,
          lines: history.lines,
          chats: history.chats,
          connection: mgr.getState(server.id),
        };
      }),
    });

    // ── Live server data reads (RCON queries, never audited) ───────────────

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/serverinfo',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const { output } = await sendRcon(ctx, server, settings, 'serverinfo', { expectJson: true, timeoutMs: 8000 });
        let info;
        try {
          info = parseServerInfo(output);
        } catch (err) {
          throw upstreamError(err);
        }

        // Oxide/uMod availability is reported separately; a failed or timed
        // out detection leaves it unknown (null) instead of falsely disabling.
        let oxide = null;
        let oxideVersion = null;
        try {
          const oxideOut = await mgr.command(server.id, 'oxide.version', { timeoutMs: 5000 });
          const parsed = parseOxideVersion(oxideOut);
          oxide = parsed.oxide;
          oxideVersion = parsed.version;
        } catch {
          oxide = null;
        }

        return {
          success: true,
          info,
          oxide,
          oxideVersion,
          connection: mgr.getState(server.id),
          fetchedAt: new Date().toISOString(),
        };
      }),
    });

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/players',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const { output } = await sendRcon(ctx, server, settings, 'playerlist', { expectJson: true, timeoutMs: 8000 });
        let players;
        try {
          players = parsePlayerList(output);
        } catch (err) {
          throw upstreamError(err);
        }
        return { success: true, players, count: players.length };
      }),
    });

    // Manual/silent player refresh. `{silent:true}` skips audit + broadcast
    // (background auto-refresh); the plain call is audited as an admin action.
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/refresh-players',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const { output } = await sendRcon(ctx, server, settings, 'playerlist', { expectJson: true, timeoutMs: 8000 });
        let players;
        try {
          players = parsePlayerList(output);
        } catch (err) {
          throw upstreamError(err);
        }
        const silent = request.body?.silent === true || request.query?.silent === '1';
        if (!silent) {
          await recordAction(ctx, {
            serverId: server.id,
            action: 'refresh-players',
            command: 'playerlist',
            detail: `игроков: ${players.length}`,
            createdBy: getUserId(ctx, request),
            transport: 'rcon',
          });
          notifyChanged(ctx, server.id, ['actions', 'players']);
        }
        return { success: true, sent: 'playerlist', transport: 'rcon', players, count: players.length };
      }),
    });

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/bans',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const { output } = await sendRcon(ctx, server, settings, 'banlistex', { timeoutMs: 9000 });
        return { success: true, bans: parseBanList(output) };
      }),
    });

    // ── Console, chat, players ─────────────────────────────────────────────

    // Validated raw console command; the response is returned to the caller.
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/command',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const command = validateCommand(request.body?.command);
        const expectJson = JSON_COMMANDS.has(firstToken(command));
        const res = await sendRcon(ctx, server, settings, command, { expectJson, timeoutMs: 12_000 });
        await recordAction(ctx, {
          serverId: server.id,
          action: 'command',
          command: res.command,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:command-sent', 'command-sent',
          { serverId: server.id, command: res.command },
          ['actions'],
        );
        return {
          success: true,
          sent: res.command,
          transport: 'rcon',
          output: String(res.output ?? '').slice(0, MAX_OUTPUT_CHARS),
        };
      }),
    });

    // Admin chat message (`say "..."`).
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/say',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const command = buildSay(request.body?.message);
        const res = await sendRcon(ctx, server, settings, command);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'say',
          command: res.command,
          detail: String(request.body?.message ?? '').slice(0, 128),
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        notifyChanged(ctx, server.id, ['actions']);
        return { success: true, sent: res.command, transport: 'rcon', output: String(res.output ?? '').slice(0, 2000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/kick',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const steamId = normalizeSteamId(body.steamId);
        const command = buildKick({ steamId, reason: body.reason });
        const res = await sendRcon(ctx, server, settings, command);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'kick',
          command: res.command,
          target: steamId,
          detail: body.reason || null,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:player-kicked', 'player-kicked',
          { serverId: server.id, steamId },
          ['actions', 'players'],
        );
        return { success: true, sent: res.command, transport: 'rcon', output: String(res.output ?? '').slice(0, 2000) };
      }),
    });

    // Shared ban/temp-ban implementation. Permanent ban = no duration;
    // temporary = `banid <id> "<name>" "<reason>" <days>d`. After banid, kick
    // the player (best effort) and persist with server.writecfg (best effort).
    const banHandler = (requireDays) => wrap(async (request, reply) => {
      const server = await loadServer(ctx, request.params.id);
      const settings = await getSettings(ctx, server.id);
      if (!requireServerEnabled(settings, reply)) return;
      const body = request.body ?? {};
      const steamId = normalizeSteamId(body.steamId);
      const days = normalizeDays(body.days, { required: requireDays });
      const command = buildBan({ steamId, name: body.name, reason: body.reason, days });
      const res = await sendRcon(ctx, server, settings, command, { timeoutMs: 12_000 });

      let kicked = false;
      let cfgSaved = false;
      try {
        await mgr.command(server.id, `kick ${steamId} "Забанен администратором"`, { timeoutMs: 5000 });
        kicked = true;
      } catch {
        kicked = false;
      }
      try {
        await mgr.command(server.id, 'server.writecfg', { timeoutMs: 5000 });
        cfgSaved = true;
      } catch {
        cfgSaved = false;
      }

      const action = days ? 'tempban' : 'ban';
      const durationLabel = days ? `${days} дн.` : 'бессрочно';
      await recordAction(ctx, {
        serverId: server.id,
        action,
        command: res.command,
        target: steamId,
        detail: [body.reason || null, durationLabel, kicked ? null : 'кик не подтверждён', cfgSaved ? null : 'writecfg не подтверждён'].filter(Boolean).join('; '),
        createdBy: getUserId(ctx, request),
        transport: 'rcon',
      });
      publish(
        ctx, server.id,
        'rust-admin:player-banned', 'player-banned',
        { serverId: server.id, steamId, days: days ?? null },
        ['actions', 'players', 'bans'],
      );
      return {
        success: true,
        sent: command,
        transport: 'rcon',
        output: String(res.output ?? '').slice(0, 4000),
        kicked,
        cfgSaved,
        ban: { steamId, name: body.name || null, reason: body.reason || null, days: days ?? null, permanent: !days },
      };
    });

    ctx.registerRoute({ method: 'POST', url: '/servers/:id/ban', preHandler: requireWrite(), handler: banHandler(false) });
    ctx.registerRoute({ method: 'POST', url: '/servers/:id/tempban', preHandler: requireWrite(), handler: banHandler(true) });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/unban',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const steamId = normalizeSteamId(body.steamId);
        const command = buildUnban({ steamId });
        const res = await sendRcon(ctx, server, settings, command);
        let cfgSaved = false;
        try {
          await mgr.command(server.id, 'server.writecfg', { timeoutMs: 5000 });
          cfgSaved = true;
        } catch {
          cfgSaved = false;
        }
        await recordAction(ctx, {
          serverId: server.id,
          action: 'unban',
          command: res.command,
          target: steamId,
          detail: cfgSaved ? null : 'writecfg не подтверждён',
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:player-unbanned', 'player-unbanned',
          { serverId: server.id, steamId },
          ['actions', 'bans', 'players'],
        );
        return {
          success: true,
          sent: command,
          transport: 'rcon',
          output: String(res.output ?? '').slice(0, 2000),
          cfgSaved,
        };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/mute',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const steamId = normalizeSteamId(body.steamId);
        const muted = body.muted === undefined ? true : normalizeBoolean(body.muted, 'muted');
        const command = buildMute({ steamId, muted });
        const res = await sendRcon(ctx, server, settings, command);
        await recordAction(ctx, {
          serverId: server.id,
          action: muted ? 'mute' : 'unmute',
          command: res.command,
          target: steamId,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:player-muted', 'player-muted',
          { serverId: server.id, steamId, muted },
          ['actions', 'players'],
        );
        return {
          success: true,
          sent: command,
          transport: 'rcon',
          output: String(res.output ?? '').slice(0, 2000),
          muted,
        };
      }),
    });

    // ── Server management actions ──────────────────────────────────────────

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/save',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const command = buildSave();
        const res = await sendRcon(ctx, server, settings, command, { timeoutMs: 20_000 });
        await recordAction(ctx, {
          serverId: server.id,
          action: 'save',
          command,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'save' },
          ['actions', 'serverinfo'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 2000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/writecfg',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const command = buildWriteCfg();
        const res = await sendRcon(ctx, server, settings, command);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'writecfg',
          command,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'writecfg' },
          ['actions', 'serverinfo'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 2000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/restart',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const seconds = normalizeRestartSeconds(request.body?.seconds);
        const command = buildRestart(seconds);
        const res = await sendRcon(ctx, server, settings, command, { timeoutMs: 8000 });
        await recordAction(ctx, {
          serverId: server.id,
          action: 'restart',
          command,
          detail: `через ${seconds} с`,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'restart', seconds },
          ['actions', 'serverinfo'],
        );
        return {
          success: true,
          sent: command,
          transport: 'rcon',
          output: String(res.output ?? '').slice(0, 2000),
          seconds,
        };
      }),
    });

    // Server time + optional smooth time progression.
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/time',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const timeCommand = buildEnvTime(body.time);
        const hasProgress = body.progress !== undefined && body.progress !== null && body.progress !== '';
        const progressValue = hasProgress ? normalizeBoolean(body.progress, 'течение времени') : null;
        const progressCommand = hasProgress ? buildProgressTime(progressValue) : null;

        const first = await sendRcon(ctx, server, settings, timeCommand);
        let secondOutput = '';
        if (progressCommand) {
          const second = await sendRcon(ctx, server, settings, progressCommand);
          secondOutput = String(second.output ?? '');
        }
        const commands = progressCommand ? [timeCommand, progressCommand] : [timeCommand];
        const output = [String(first.output ?? ''), secondOutput].filter(Boolean).join('\n').slice(0, 4000);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'time',
          command: commands.join('; '),
          target: String(body.time),
          detail: progressValue !== null ? `плавное время: ${progressValue ? 'вкл' : 'выкл'}` : null,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'time', time: Number(body.time), progress: progressValue },
          ['actions', 'serverinfo'],
        );
        return {
          success: true,
          sent: timeCommand,
          commands,
          transport: 'rcon',
          output,
          time: Number(body.time),
          progress: progressValue,
        };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/weather',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const type = String(body.type ?? '').trim().toLowerCase();
        const value = Number(body.value);
        const command = buildWeather(type, value);
        const res = await sendRcon(ctx, server, settings, command);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'weather',
          command,
          target: type,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'weather', type, value },
          ['actions', 'serverinfo'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 2000) };
      }),
    });

    // Rates and allowed cvars (validated against the backend allowlist).
    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/cvar',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const cvar = String(body.cvar ?? '').trim();
        const command = buildCvar(cvar, body.value);
        const res = await sendRcon(ctx, server, settings, command);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'cvar',
          command,
          target: cvar,
          detail: String(body.value ?? '').slice(0, 128),
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'cvar', cvar, value: String(body.value ?? '') },
          ['actions', 'serverinfo'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 2000) };
      }),
    });

    // ── Oxide / uMod plugins & permissions ─────────────────────────────────

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/oxide/plugins',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const { output } = await sendRcon(ctx, server, settings, 'oxide.plugins', { timeoutMs: 12_000 });
        const parsed = parseOxidePluginsResponse(output);
        return {
          success: true,
          oxide: parsed.oxide,
          plugins: parsed.plugins.slice(0, 500),
          raw: parsed.oxide ? null : String(parsed.raw || '').slice(0, 300),
        };
      }),
    });

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/oxide/permissions',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        const groupsRes = await sendRcon(ctx, server, settings, buildOxideShow('groups'), { timeoutMs: 12_000 });
        const groupsParsed = parseOxideShow(groupsRes.output);
        if (!groupsParsed.oxide) {
          return {
            success: true,
            oxide: false,
            groups: [],
            permissions: [],
            raw: String(groupsParsed.raw || '').slice(0, 300),
          };
        }
        let permissions = [];
        try {
          const permsRes = await sendRcon(ctx, server, settings, buildOxideShow('perms'), { timeoutMs: 12_000 });
          const permsParsed = parseOxideShow(permsRes.output);
          if (permsParsed.oxide) permissions = permsParsed.items.slice(0, 2000);
        } catch (err) {
          ctx.logger.debug({ err: err?.message, serverId: server.id }, 'Rust Admin oxide.show perms failed');
        }
        return {
          success: true,
          oxide: true,
          groups: groupsParsed.items.slice(0, 200),
          permissions,
        };
      }),
    });

    const assertOxidePresent = (output) => {
      if (isNotFound(output)) throw bad('Oxide/uMod не обнаружен на этом сервере', 409);
    };

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/oxide/reload',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const name = normalizePluginName(request.body?.name, { allowWildcard: true });
        const command = buildOxideReload(name);
        const res = await sendRcon(ctx, server, settings, command, { timeoutMs: 20_000 });
        assertOxidePresent(res.output);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'oxide_reload',
          command,
          target: name,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'oxide_reload', name },
          ['actions', 'oxide', 'permissions'],
        );
        return { success: true, sent: command, transport: 'rcon', name, output: String(res.output ?? '').slice(0, 6000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/oxide/load',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const name = normalizePluginName(request.body?.name);
        const command = buildOxideLoad(name);
        const res = await sendRcon(ctx, server, settings, command, { timeoutMs: 20_000 });
        assertOxidePresent(res.output);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'oxide_load',
          command,
          target: name,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'oxide_load', name },
          ['actions', 'oxide', 'permissions'],
        );
        return { success: true, sent: command, transport: 'rcon', name, output: String(res.output ?? '').slice(0, 6000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/oxide/unload',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const name = normalizePluginName(request.body?.name);
        const command = buildOxideUnload(name);
        const res = await sendRcon(ctx, server, settings, command, { timeoutMs: 20_000 });
        assertOxidePresent(res.output);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'oxide_unload',
          command,
          target: name,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'oxide_unload', name },
          ['actions', 'oxide', 'permissions'],
        );
        return { success: true, sent: command, transport: 'rcon', name, output: String(res.output ?? '').slice(0, 6000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/oxide/permission',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const op = String(body.op ?? '').trim().toLowerCase();
        const kind = String(body.kind ?? '').trim().toLowerCase();
        const target = kind === 'group' ? String(body.target ?? '').trim() : normalizeOxideTarget(body.target);
        const permissionRaw = body.permission;
        const command = buildOxideGrant({ op, kind, target, permission: permissionRaw });
        const res = await sendRcon(ctx, server, settings, command);
        assertOxidePresent(res.output);
        const action = op === 'revoke' ? 'oxide_revoke' : 'oxide_grant';
        await recordAction(ctx, {
          serverId: server.id,
          action,
          command,
          target: `${kind}:${target}`,
          detail: String(permissionRaw ?? ''),
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action, kind, target, permission: String(permissionRaw ?? '') },
          ['actions', 'permissions', 'oxide'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 4000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/oxide/group',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const op = String(body.op ?? '').trim().toLowerCase();
        const command = buildOxideGroup({ op, name: body.name });
        const res = await sendRcon(ctx, server, settings, command);
        assertOxidePresent(res.output);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'oxide_group',
          command,
          target: String(body.name ?? ''),
          detail: op,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'oxide_group', op, name: String(body.name ?? '') },
          ['actions', 'permissions', 'oxide'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 4000) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/oxide/usergroup',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const body = request.body ?? {};
        const op = String(body.op ?? '').trim().toLowerCase();
        const userId = normalizeOxideTarget(body.userId);
        const command = buildOxideUserGroup({ op, userId, group: body.group });
        const res = await sendRcon(ctx, server, settings, command);
        assertOxidePresent(res.output);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'oxide_usergroup',
          command,
          target: userId,
          detail: `${op} ${String(body.group ?? '')}`,
          createdBy: getUserId(ctx, request),
          transport: 'rcon',
        });
        publish(
          ctx, server.id,
          'rust-admin:server-action', 'server-action',
          { serverId: server.id, action: 'oxide_usergroup', op, userId, group: String(body.group ?? '') },
          ['actions', 'permissions', 'oxide'],
        );
        return { success: true, sent: command, transport: 'rcon', output: String(res.output ?? '').slice(0, 4000) };
      }),
    });

    // ── Audit log ──────────────────────────────────────────────────────────

    // GET /servers/:id/actions?user=&action=&search=&from=YYYY-MM-DD&to=YYYY-MM-DD&page=&pageSize=
    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/actions',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const q = request.query ?? {};
        const all = await backfillActorNames(
          ctx,
          await ctx.collection('rust_actions').find({ serverId: server.id }, { sort: { createdAt: -1 } }),
        );
        const filtered = applyActionFilters(all, {
          user: q.user, action: q.action, search: q.search, from: q.from, to: q.to,
        });
        // Legacy callers pass only `limit`: treat it as page 1 of that size.
        const pageSize = q.page || q.pageSize
          ? q.pageSize
          : Math.min(100, Math.max(1, Number(q.limit) || 30));
        const page = paginateActions(filtered, q.page || 1, pageSize);
        return {
          success: true,
          actions: page.items,
          total: page.total,
          page: page.page,
          pageSize: page.pageSize,
          users: distinctActors(all),
        };
      }),
    });

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/actions.csv',
      preHandler: requireRead(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const q = request.query ?? {};
        const all = await backfillActorNames(
          ctx,
          await ctx.collection('rust_actions').find({ serverId: server.id }, { sort: { createdAt: -1 } }),
        );
        const filtered = applyActionFilters(all, {
          user: q.user, action: q.action, search: q.search, from: q.from, to: q.to,
        }).slice(0, MAX_ACTION_HISTORY);
        const csv = actionsToCsv(filtered);
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="rust-admin-audit-${server.id}.csv"`)
          .send(csv);
      }),
    });

    // ── Scheduled tasks (CRUD + manual run) ────────────────────────────────

    ctx.registerRoute({
      method: 'GET',
      url: '/servers/:id/tasks',
      preHandler: requireRead(),
      handler: wrap(async (request) => {
        const server = await loadServer(ctx, request.params.id);
        const tasks = await loadTasks(ctx, server.id);
        return { success: true, tasks: tasks.map(serializeTask) };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/tasks',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const existing = await loadTasks(ctx, server.id);
        if (existing.length >= MAX_TASKS_PER_SERVER) {
          return reply.status(400).send({
            success: false,
            error: `слишком много задач для одного сервера (максимум ${MAX_TASKS_PER_SERVER})`,
          });
        }
        const fields = normalizeTaskInput(request.body ?? {});
        if (fields.enabled) {
          try {
            registerCron(ctx, fields.cron);
          } catch (err) {
            return reply.status(400).send({
              success: false,
              error: `некорректное cron-выражение: ${err?.message || err}`,
            });
          }
        }
        const user = getUserId(ctx, request);
        const now = new Date().toISOString();
        const doc = {
          id: makeTaskId(),
          serverId: server.id,
          ...fields,
          createdBy: user,
          createdByName: await actorName(ctx, user),
          createdAt: now,
          updatedAt: now,
          lastRunAt: null,
          lastResult: null,
          lastStatus: null,
        };
        await ctx.collection('rust_tasks').insert(doc);
        await recordAction(ctx, {
          serverId: server.id,
          action: 'task-create',
          command: fields.cron,
          target: fields.name,
          detail: describeTaskAction(fields),
          createdBy: user,
        });
        notifyChanged(ctx, server.id, ['actions', 'tasks']);
        return { success: true, task: serializeTask(doc) };
      }),
    });

    ctx.registerRoute({
      method: 'PUT',
      url: '/servers/:id/tasks/:taskId',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const taskId = request.params.taskId;
        const col = ctx.collection('rust_tasks');
        const existing = await col.findOne({ serverId: server.id, id: taskId });
        if (!existing) return reply.status(404).send({ success: false, error: 'задача не найдена' });
        const body = request.body && typeof request.body === 'object' ? request.body : {};
        let fields;
        try {
          fields = normalizeTaskInput({
            name: body.name !== undefined ? body.name : existing.name,
            cron: body.cron !== undefined ? body.cron : existing.cron,
            action: body.action !== undefined ? body.action : existing.action,
            message: body.message !== undefined ? body.message : existing.message,
            seconds: body.seconds !== undefined ? body.seconds : existing.seconds,
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled !== false,
          });
        } catch (err) {
          return reply.status(400).send({ success: false, error: err?.message || 'некорректные параметры задачи' });
        }
        if (fields.enabled) {
          try {
            registerCron(ctx, fields.cron);
          } catch (err) {
            return reply.status(400).send({
              success: false,
              error: `некорректное cron-выражение: ${err?.message || err}`,
            });
          }
        }
        const now = new Date().toISOString();
        await col.update({ serverId: server.id, id: taskId }, { $set: { ...fields, updatedAt: now } });
        await recordAction(ctx, {
          serverId: server.id,
          action: 'task-update',
          command: fields.cron,
          target: fields.name,
          detail: `${fields.enabled ? 'вкл' : 'выкл'}; ${describeTaskAction(fields)}`,
          createdBy: getUserId(ctx, request),
        });
        notifyChanged(ctx, server.id, ['actions', 'tasks']);
        const fresh = await col.findOne({ serverId: server.id, id: taskId });
        return { success: true, task: serializeTask(fresh ?? { ...existing, ...fields, updatedAt: now }) };
      }),
    });

    ctx.registerRoute({
      method: 'DELETE',
      url: '/servers/:id/tasks/:taskId',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const taskId = request.params.taskId;
        const col = ctx.collection('rust_tasks');
        const existing = await col.findOne({ serverId: server.id, id: taskId });
        if (!existing) return reply.status(404).send({ success: false, error: 'задача не найдена' });
        await col.delete({ serverId: server.id, id: taskId });
        await recordAction(ctx, {
          serverId: server.id,
          action: 'task-delete',
          command: existing.cron,
          target: existing.name,
          detail: describeTaskAction(existing),
          createdBy: getUserId(ctx, request),
        });
        notifyChanged(ctx, server.id, ['actions', 'tasks']);
        return { success: true, deleted: taskId };
      }),
    });

    ctx.registerRoute({
      method: 'POST',
      url: '/servers/:id/tasks/:taskId/run',
      preHandler: requireWrite(),
      handler: wrap(async (request, reply) => {
        const server = await loadServer(ctx, request.params.id);
        const settings = await getSettings(ctx, server.id);
        if (!requireServerEnabled(settings, reply)) return;
        const taskId = request.params.taskId;
        const task = await ctx.collection('rust_tasks').findOne({ serverId: server.id, id: taskId });
        if (!task) return reply.status(404).send({ success: false, error: 'задача не найдена' });
        if (runningTaskIds.has(taskId)) {
          return reply.status(409).send({ success: false, error: 'задача уже выполняется' });
        }
        runningTaskIds.add(taskId);
        try {
          const result = await executeTask(ctx, task, { trigger: 'manual', userId: getUserId(ctx, request) });
          return { success: true, task: serializeTask(task), ...result };
        } finally {
          runningTaskIds.delete(taskId);
        }
      }),
    });
  },

  async onEnable(ctx) {
    active = true;
    liveCtx = ctx;
    ensureManager();
    await refreshSchedules(ctx);
    ctx.logger.info('Rust Admin plugin enabled');
  },

  async onDisable(ctx) {
    active = false;
    try {
      manager?.disconnectAll();
    } catch (err) {
      ctx.logger.debug({ err: err?.message }, 'Rust Admin disconnectAll failed on disable');
    }
    ctx.logger.info('Rust Admin plugin disabled');
  },

  async onUnload(ctx) {
    active = false;
    try {
      manager?.disconnectAll({ clearHistory: true });
    } catch (err) {
      ctx.logger.debug({ err: err?.message }, 'Rust Admin disconnectAll failed on unload');
    }
    manager = null;
    liveCtx = null;
    cfgCache.clear();
    runningTaskIds.clear();
    ctx.logger.info('Rust Admin plugin unloaded');
  },
};

export default plugin;
