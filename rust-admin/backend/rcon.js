/**
 * Rust Admin — WebRCON transport.
 *
 * Rust's WebRCON is a WebSocket at ws://host:port/<url-encoded password>.
 * Requests are JSON `{ Identifier, Message, Name: 'WebRcon' }`; responses
 * echo the Identifier with `{ Identifier, Message, Type, Stacktrace }`.
 *
 * Uses the global WebSocket available in Node 22+ (no npm dependencies).
 * `createRconManager` keeps one persistent socket per server with automatic
 * reconnect, a pending request map, a live console/chat ring buffer and
 * listeners for the plugin backend. `probeRcon` tests credentials on a
 * throwaway socket.
 */

import { isNotFound, looksJson, parseChatMessage, parseJsonLoose } from './parsers.js';

// Oxide/Carbon hook timing notices that Rust echoes with the same Identifier
// as an in-flight command; they are console output, never the response.
const LOG_NOISE_RE =
  /^\s*(\[[^\]]*\]\s*)*(Calling '[^']+' on '[^']+' took \d+(\.\d+)?\s*ms|\S+ took \d+(\.\d+)?\s*ms (to|in) )/i;

export function isLogNoise(text) {
  return LOG_NOISE_RE.test(String(text ?? ''));
}

export function buildRconUrl(host, port, password) {
  const rawHost = String(host ?? '').trim();
  if (!rawHost) throw new Error('не указан хост RCON');
  const h = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('некорректный порт RCON');
  const pass = String(password ?? '');
  if (!pass) throw new Error('не указан пароль RCON');
  return `ws://${h}:${p}/${encodeURIComponent(pass)}`;
}

async function messageToText(data) {
  if (typeof data === 'string') return data;
  if (data == null) return '';
  if (typeof data === 'object') {
    if (typeof data.text === 'function') return data.text();
    if (data instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(data));
    if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  }
  return String(data);
}

function mapSocketError(err, phase = 'connect') {
  const e = err?.error ?? err;
  const raw = String(e?.message || e?.type || e?.code || '').trim();
  if (/ECONNREFUSED|connection refused/i.test(raw)) {
    return 'соединение с RCON отклонено (сервер выключен или неверный порт)';
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(raw)) return 'адрес RCON не найден (проверьте хост)';
  if (/EHOSTUNREACH|ENETUNREACH/i.test(raw)) return 'хост RCON недоступен по сети';
  if (/ETIMEDOUT|timeout/i.test(raw)) return 'таймаут подключения к RCON';
  if (/101|401|403|handshake|status code/i.test(raw)) {
    return 'не удалось подключиться к RCON (неверный пароль или порт)';
  }
  if (phase === 'send') return `не удалось отправить команду по RCON${raw ? ` (${raw.slice(0, 120)})` : ''}`;
  return `не удалось подключиться к RCON${raw ? ` (${raw.slice(0, 120)})` : ''}`;
}

function closeReason(ev) {
  const code = Number(ev?.code);
  const reason = String(ev?.reason || '').trim();
  if (reason) return `соединение RCON закрыто: ${reason}`;
  if (code === 1000) return 'соединение RCON закрыто сервером';
  if (code === 1006) return 'соединение RCON прервано (неверный пароль или сервер недоступен)';
  return `соединение RCON закрыто${Number.isFinite(code) && code > 0 ? ` (код ${code})` : ''}`;
}

/**
 * Test RCON credentials on a throwaway socket: connects, sends `serverinfo`
 * and resolves `{ info, raw }`. Rejects with a Russian error message.
 */
export function probeRcon({ host, port, password, timeoutMs = 7000, WebSocketImpl } = {}) {
  const WS = WebSocketImpl || globalThis.WebSocket;
  return new Promise((resolve, reject) => {
    let ws = null;
    let settled = false;
    let opened = false;
    let timer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      timer = null;
      try {
        ws?.close();
      } catch {
        /* already closed */
      }
      fn(value);
    };

    if (typeof WS !== 'function') {
      reject(new Error('WebSocket недоступен в этой среде (требуется Node.js 22+)'));
      return;
    }
    let url;
    try {
      url = buildRconUrl(host, port, password);
    } catch (err) {
      reject(err);
      return;
    }

    timer = setTimeout(() => {
      finish(reject, new Error('таймаут подключения к RCON (проверьте хост, порт и файрвол)'));
    }, Math.max(1000, timeoutMs));

    try {
      ws = new WS(url);
    } catch (err) {
      finish(reject, new Error(mapSocketError(err, 'open')));
      return;
    }

    ws.onopen = () => {
      opened = true;
      try {
        ws.send(JSON.stringify({ Identifier: 1, Message: 'serverinfo', Name: 'WebRcon' }));
      } catch (err) {
        finish(reject, new Error(mapSocketError(err, 'send')));
      }
    };

    ws.onmessage = async (ev) => {
      let msg;
      try {
        const text = await messageToText(typeof ev === 'object' && ev !== null && 'data' in ev ? ev.data : ev);
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || Number(msg.Identifier) !== 1) return;
      const body = String(msg.Message ?? '');
      if (isLogNoise(body)) return;
      const parsed = parseJsonLoose(body);
      const info = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
      finish(resolve, { info, raw: body.slice(0, 4000) });
    };

    ws.onerror = (ev) => {
      if (opened || settled) return;
      finish(reject, new Error(mapSocketError(ev?.error ?? ev, 'open')));
    };

    ws.onclose = (ev) => {
      if (settled) return;
      finish(
        reject,
        new Error(
          opened
            ? 'RCON закрыл соединение (неверный пароль?)'
            : `не удалось подключиться к RCON (соединение закрыто${
                Number(ev?.code) > 0 ? `, код ${ev.code}` : ''
              }; проверьте пароль)`,
        ),
      );
    };
  });
}

const MAX_CONSOLE_LINES = 400;
const MAX_CHAT_MESSAGES = 200;
const MAX_LINE_LENGTH = 4000;

/**
 * Persistent per-server WebRCON connection manager.
 *
 * Events delivered to `onEvent`:
 *   { type: 'line', serverId, line, ts }
 *   { type: 'chat', serverId, chat, ts }
 *   { type: 'status', serverId, state: { connected, connecting, host, port, source, lastError } }
 */
export function createRconManager({
  onEvent = () => {},
  WebSocketImpl,
  reconnectBaseMs = 2000,
  reconnectMaxMs = 30000,
  connectTimeoutMs = 7000,
  commandTimeoutMs = 10000,
  maxConsoleLines = MAX_CONSOLE_LINES,
  maxChatMessages = MAX_CHAT_MESSAGES,
} = {}) {
  const conns = new Map();
  const histories = new Map();
  const getWS = () => WebSocketImpl || globalThis.WebSocket;

  function emit(ev) {
    try {
      onEvent(ev);
    } catch {
      /* listeners must never break the transport */
    }
  }

  function historyOf(serverId) {
    let h = histories.get(serverId);
    if (!h) {
      h = { lines: [], chats: [] };
      histories.set(serverId, h);
    }
    return h;
  }

  function stateOf(conn) {
    return {
      connected: Boolean(conn?.connected),
      connecting: Boolean(conn?.connecting),
      host: conn?.target?.host ?? null,
      port: conn?.target?.port ?? null,
      source: conn?.target?.source ?? null,
      lastError: conn?.lastError ?? null,
    };
  }

  function emitStatus(conn) {
    emit({ type: 'status', serverId: conn.serverId, state: stateOf(conn) });
  }

  function pushLine(serverId, rawLine, ts) {
    const line = String(rawLine ?? '').replace(/\r$/, '').slice(0, MAX_LINE_LENGTH);
    if (!line.trim()) return;
    const h = historyOf(serverId);
    h.lines.push({ ts, line });
    if (h.lines.length > maxConsoleLines) h.lines.splice(0, h.lines.length - maxConsoleLines);
    emit({ type: 'line', serverId, line, ts });
  }

  function pushServerText(serverId, text, ts) {
    for (const line of String(text ?? '').split(/\r?\n/)) {
      if (line.trim()) pushLine(serverId, line, ts);
    }
  }

  function pushChat(serverId, chat, ts) {
    const h = historyOf(serverId);
    h.chats.push({ ...chat, ts });
    if (h.chats.length > maxChatMessages) h.chats.splice(0, h.chats.length - maxChatMessages);
    emit({ type: 'chat', serverId, chat: { ...chat, ts }, ts });
  }

  function settleWaiters(conn, err) {
    const waiters = conn.waiters;
    conn.waiters = [];
    for (const w of waiters) {
      clearTimeout(w.timer);
      if (err) w.reject(err);
      else w.resolve(stateOf(conn));
    }
  }

  function rejectPending(conn, message) {
    for (const p of conn.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    conn.pending.clear();
  }

  /**
   * Close the current socket, if any, without scheduling a reconnect.
   * Returns true when a socket was actually dropped.
   */
  function dropSocket(conn, message, { emitEvent = true } = {}) {
    const ws = conn.ws;
    const had = Boolean(ws);
    if (conn.connectTimer) {
      clearTimeout(conn.connectTimer);
      conn.connectTimer = null;
    }
    conn.ws = null;
    conn.connected = false;
    conn.connecting = false;
    if (ws) {
      // Detach handlers before closing so the async close event cannot
      // double-schedule reconnect or reject the next attempt's requests.
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
      } catch {
        /* ignore */
      }
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    if (message !== null && message !== undefined) conn.lastError = message;
    const failMessage = message || 'соединение RCON закрыто';
    rejectPending(conn, failMessage);
    if (conn.waiters.length > 0) settleWaiters(conn, new Error(failMessage));
    if (emitEvent && (had || conn.lastError)) emitStatus(conn);
    return had;
  }

  function scheduleReconnect(conn) {
    if (!conn.wanted || !conn.target || conn.reconnectTimer) return;
    const delay = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** Math.min(conn.attempts, 5));
    conn.attempts += 1;
    conn.reconnectTimer = setTimeout(() => {
      conn.reconnectTimer = null;
      if (!conn.wanted || !conn.target) return;
      if (conn.ws) return;
      openSocket(conn);
    }, delay);
  }

  function handleTeardown(conn, ws, message) {
    if (conn.ws !== ws) return;
    dropSocket(conn, message);
    scheduleReconnect(conn);
  }

  async function handleMessage(conn, raw) {
    let text;
    try {
      text = await messageToText(raw);
    } catch {
      return;
    }
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    const now = new Date().toISOString();
    const rawId = msg.Identifier;
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    const body = String(msg.Message ?? '');

    if (Number.isFinite(id) && conn.pending.has(id)) {
      const p = conn.pending.get(id);
      // Rust may echo console/log output with the request's Identifier while
      // the command is still running. Forward it to the live console and keep
      // waiting for the real response.
      if (isLogNoise(body) || (p.expectJson && !looksJson(body) && !isNotFound(body))) {
        pushServerText(conn.serverId, body, now);
        return;
      }
      clearTimeout(p.timer);
      conn.pending.delete(id);
      p.resolve(body);
      return;
    }

    if (String(msg.Type ?? '').toLowerCase() === 'chat') {
      const chat = parseChatMessage(body);
      if (chat) {
        pushChat(conn.serverId, chat, now);
        return;
      }
    }

    // Unsolicited console / log output.
    if (body.trim()) pushServerText(conn.serverId, body, now);
  }

  function openSocket(conn) {
    const WS = getWS();
    if (typeof WS !== 'function') {
      conn.connecting = false;
      conn.lastError = 'WebSocket недоступен в этой среде (требуется Node.js 22+)';
      emitStatus(conn);
      return;
    }
    let ws;
    try {
      ws = new WS(buildRconUrl(conn.target.host, conn.target.port, conn.target.password));
    } catch (err) {
      conn.connecting = false;
      conn.lastError = mapSocketError(err, 'open');
      emitStatus(conn);
      scheduleReconnect(conn);
      return;
    }
    conn.ws = ws;
    conn.connecting = true;
    emitStatus(conn);

    conn.connectTimer = setTimeout(() => {
      if (conn.ws !== ws || conn.connected) return;
      conn.lastError = 'таймаут подключения к RCON (проверьте хост, порт и файрвол)';
      handleTeardown(conn, ws, conn.lastError);
    }, connectTimeoutMs);

    ws.onopen = () => {
      if (conn.ws !== ws) return;
      if (conn.connectTimer) {
        clearTimeout(conn.connectTimer);
        conn.connectTimer = null;
      }
      conn.connected = true;
      conn.connecting = false;
      conn.attempts = 0;
      conn.lastError = null;
      settleWaiters(conn, null);
      emitStatus(conn);
    };

    ws.onmessage = (ev) => {
      if (conn.ws !== ws) return;
      void handleMessage(conn, ev?.data ?? ev);
    };

    ws.onerror = (ev) => {
      if (conn.ws !== ws) return;
      conn.lastError = mapSocketError(ev?.error ?? ev, conn.connected ? 'io' : 'open');
    };

    ws.onclose = (ev) => {
      if (conn.ws !== ws) return;
      const message =
        conn.lastError || (conn.connected ? 'соединение RCON закрыто сервером' : closeReason(ev));
      handleTeardown(conn, ws, message);
    };
  }

  /** Ensure a connection to `target` exists (opening or retrying immediately). */
  function ensure(serverId, target) {
    if (!target || !target.host || !target.port || !target.password) {
      throw new Error('некорректные параметры подключения RCON');
    }
    let conn = conns.get(serverId);
    if (!conn) {
      conn = {
        serverId,
        target: null,
        ws: null,
        wanted: false,
        connected: false,
        connecting: false,
        attempts: 0,
        nextId: 1000,
        lastError: null,
        reconnectTimer: null,
        connectTimer: null,
        pending: new Map(),
        waiters: [],
      };
      conns.set(serverId, conn);
    }
    const prev = conn.target;
    const same = Boolean(
      prev &&
        prev.host === target.host &&
        prev.port === target.port &&
        prev.password === target.password,
    );
    conn.target = {
      host: target.host,
      port: target.port,
      password: target.password,
      source: target.source ?? null,
    };
    conn.wanted = true;

    if (same) {
      if (conn.connected || conn.connecting || conn.ws) return stateOf(conn);
      if (conn.reconnectTimer) {
        // A manual/API-triggered ensure retries immediately instead of waiting
        // for the backoff timer.
        clearTimeout(conn.reconnectTimer);
        conn.reconnectTimer = null;
      }
      conn.attempts = 0;
      conn.lastError = null;
      openSocket(conn);
      return stateOf(conn);
    }

    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    if (conn.ws) dropSocket(conn, null, { emitEvent: false });
    conn.attempts = 0;
    conn.lastError = null;
    openSocket(conn);
    return stateOf(conn);
  }

  /** Disconnect a server. With `forget`, the target is cleared as well. */
  function disconnect(serverId, { forget = false } = {}) {
    const conn = conns.get(serverId);
    if (!conn) return;
    conn.wanted = false;
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    if (forget) conn.target = null;
    conn.lastError = null;
    dropSocket(conn, null);
  }

  /** Close every socket (plugin disable/unload). */
  function disconnectAll({ clearHistory = false } = {}) {
    for (const conn of conns.values()) {
      conn.wanted = false;
      if (conn.reconnectTimer) {
        clearTimeout(conn.reconnectTimer);
        conn.reconnectTimer = null;
      }
      conn.target = null;
      conn.lastError = null;
      dropSocket(conn, null, { emitEvent: false });
    }
    conns.clear();
    if (clearHistory) histories.clear();
  }

  /** Resolve once connected, or reject with the last connection error. */
  function whenConnected(serverId, timeoutMs = connectTimeoutMs + 1000) {
    const conn = conns.get(serverId);
    if (!conn || !conn.target) return Promise.reject(new Error('RCON не настроен для этого сервера'));
    if (conn.connected) return Promise.resolve(stateOf(conn));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const idx = conn.waiters.indexOf(waiter);
        if (idx >= 0) conn.waiters.splice(idx, 1);
        reject(new Error(conn.lastError || 'таймаут подключения к RCON'));
      }, Math.max(1000, timeoutMs));
      conn.waiters.push(waiter);
    });
  }

  /** Send a command on an already connected socket. */
  function command(serverId, cmd, { expectJson = false, timeoutMs = commandTimeoutMs } = {}) {
    const conn = conns.get(serverId);
    if (!conn || !conn.connected || !conn.ws) {
      return Promise.reject(new Error('соединение RCON не установлено'));
    }
    let id = conn.nextId;
    conn.nextId += 1;
    if (conn.nextId > 2_000_000_000) conn.nextId = 1000;
    while (conn.pending.has(id)) {
      id += 1;
      if (id > 2_000_000_000) id = 1000;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (conn.pending.delete(id)) reject(new Error('таймаут ответа RCON'));
      }, Math.max(500, timeoutMs));
      conn.pending.set(id, { resolve, reject, timer, expectJson });
      try {
        conn.ws.send(JSON.stringify({ Identifier: id, Message: String(cmd), Name: 'WebRcon' }));
      } catch (err) {
        clearTimeout(timer);
        conn.pending.delete(id);
        reject(new Error(mapSocketError(err, 'send')));
      }
    });
  }

  function getState(serverId) {
    return stateOf(conns.get(serverId));
  }

  function getHistory(serverId) {
    const h = histories.get(serverId);
    return {
      lines: h ? h.lines.slice() : [],
      chats: h ? h.chats.slice() : [],
    };
  }

  return {
    ensure,
    disconnect,
    disconnectAll,
    whenConnected,
    command,
    getState,
    getHistory,
  };
}
