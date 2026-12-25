/**
 * Rust Admin — RCON target auto-detection.
 *
 * Resolution order (all pure except the optional config-file reader):
 *   host     — manual rconHost, otherwise the server's primary IP
 *   port     — manual rconPort, +rcon.port / RCON_PORT, cfg rcon.port, 28016
 *   password — manual rconPassword, +rcon.password, RCON_PASS / RCON_PASSWORD,
 *              server.cfg / rustserver.cfg (through the panel file tunnel)
 *
 * The password is only ever returned to the backend transport layer; API
 * responses expose the source name, never the secret.
 */

export const DEFAULT_RCON_PORT = 28016;

const IDENTITY_RE = /^[A-Za-z0-9_-]{1,48}$/;

/** Upper-case environment map; non-string values are stringified. */
export function normalizeEnv(env) {
  const out = {};
  if (!env || typeof env !== 'object') return out;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || value === null) continue;
    out[String(key).toUpperCase()] = String(value);
  }
  return out;
}

/** Replace Pterodactyl-style {{VAR}} placeholders with environment values. */
export function substituteVars(text, env) {
  const map = normalizeEnv(env);
  return String(text ?? '').replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, name) => map[String(name).toUpperCase()] ?? '');
}

/** Split a startup command into tokens, honouring single/double quotes. */
export function tokenizeCommand(text) {
  const source = String(text ?? '');
  const tokens = [];
  let token = '';
  let inToken = false;
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && i + 1 < source.length) {
        i += 1;
        token += source[i];
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(token);
        token = '';
        inToken = false;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < source.length) {
      i += 1;
      token += source[i];
      inToken = true;
      continue;
    }
    token += ch;
    inToken = true;
  }
  if (inToken) tokens.push(token);
  return tokens;
}

/**
 * Extract `+key value` startup parameters (lower-cased keys). Handles quoted
 * values, {{VAR}} placeholders and repeated keys (last one wins).
 */
export function extractStartupParams(startupCommand, env) {
  const params = {};
  const tokens = tokenizeCommand(substituteVars(startupCommand, env));
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token.startsWith('+') || token.length < 2) continue;
    const key = token.slice(1).toLowerCase();
    const next = tokens[i + 1];
    if (next === undefined || (next.startsWith('+') && /^\+[A-Za-z]/.test(next))) {
      params[key] = '';
      continue;
    }
    params[key] = next;
    i += 1;
  }
  return params;
}

function cleanPlaceholder(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/\{\{[^}]*\}\}/.test(raw)) return '';
  return raw;
}

/** Parse an integer port from a number or string, or return null. */
export function parsePort(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function firstEnv(envMap, keys, { trim = true } = {}) {
  for (const key of keys) {
    const raw = envMap[key];
    if (raw === undefined || raw === null) continue;
    const value = trim ? String(raw).trim() : String(raw);
    if (value !== '') return value;
  }
  return '';
}

/**
 * Parse a Rust server.cfg-style file into a lower-cased key → value map.
 * Supports quoted values, escaped quotes and // or # comment lines.
 */
export function parseCfgPairs(text) {
  const pairs = {};
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_.-]+)\s+(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const rest = m[2].trim();
    let value;
    let after = '';
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0];
      let out = '';
      let i = 1;
      for (; i < rest.length; i += 1) {
        const ch = rest[i];
        if (ch === '\\' && i + 1 < rest.length) {
          i += 1;
          out += rest[i];
          continue;
        }
        if (ch === quote) break;
        out += ch;
      }
      value = out;
      after = rest.slice(Math.min(i + 1, rest.length)).trim();
    } else {
      const noComment = rest.replace(/\s+(?:\/\/|#).*$/, '');
      const idx = noComment.search(/\s/);
      value = idx === -1 ? noComment : noComment.slice(0, idx);
      after = idx === -1 ? '' : noComment.slice(idx).trim();
    }
    // Ignore trailing comments; a non-comment trailing token means this line
    // is not a simple key/value pair (e.g. a command with arguments).
    if (after && !after.startsWith('//') && !after.startsWith('#')) continue;
    pairs[key] = value;
  }
  return pairs;
}

/** Pull RCON password/port out of a Rust server.cfg / rustserver.cfg text. */
export function parseCfgRcon(text) {
  const pairs = parseCfgPairs(text);
  const passwordRaw = pairs['rcon.password'] ?? pairs['rcon_password'] ?? '';
  const password = String(passwordRaw || '').trim() ? String(passwordRaw) : '';
  const port = parsePort(pairs['rcon.port'] ?? pairs['rcon_port']);
  return { password: password || null, port };
}

/**
 * Resolve everything detectable without a file tunnel.
 * Returns `{ host, hostError, port, portSource, portExplicit, password,
 * source, identity, cfgPaths }`.
 */
export function resolveRconStatic(server, settings = {}) {
  const env = normalizeEnv(server?.environment);
  const startup = extractStartupParams(server?.startupCommand, env);

  // Port: manual > +rcon.port > RCON_PORT > default 28016.
  const manualPort = parsePort(settings.rconPort);
  const startupPort = parsePort(cleanPlaceholder(startup['rcon.port']));
  const envPort = parsePort(firstEnv(env, ['RCON_PORT', 'RCONPORT']));
  let port = DEFAULT_RCON_PORT;
  let portSource = 'default';
  let portExplicit = false;
  if (manualPort) {
    port = manualPort;
    portSource = 'manual';
    portExplicit = true;
  } else if (startupPort) {
    port = startupPort;
    portSource = 'startup';
    portExplicit = true;
  } else if (envPort) {
    port = envPort;
    portSource = 'env';
    portExplicit = true;
  }

  // Password source: manual > startup command > environment.
  const manualPassword = typeof settings.rconPassword === 'string' ? settings.rconPassword : '';
  const startupPassword = cleanPlaceholder(startup['rcon.password']);
  const envPassword = firstEnv(env, ['RCON_PASS', 'RCON_PASSWORD', 'RCONPASS'], { trim: false }).trim();
  let password = '';
  let source = null;
  if (manualPassword) {
    password = manualPassword;
    source = 'manual';
  } else if (startupPassword) {
    password = startupPassword;
    source = 'startup';
  } else if (envPassword) {
    password = envPassword;
    source = 'env';
  }

  // Server identity controls where Rust writes server.cfg.
  const identityRaw = cleanPlaceholder(startup['server.identity'] ?? startup['server.identitydir']);
  const identity = IDENTITY_RE.test(identityRaw) ? identityRaw : 'rust';
  const cfgPaths = [
    `server/${identity}/cfg/server.cfg`,
    `server/${identity}/server.cfg`,
    'rustserver.cfg',
    'server.cfg',
  ];

  // Host: manual override, otherwise the server's primary allocation IP.
  const host = String(settings.rconHost || server?.primaryIp || '').trim();
  let hostError = null;
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (!host) {
    hostError = 'не указан адрес для RCON (задайте rconHost в настройках)';
  } else if (bareHost === '0.0.0.0' || bareHost === '::' || bareHost === '') {
    hostError = 'адрес сервера 0.0.0.0 недоступен для RCON — укажите rconHost в настройках';
  }

  return {
    host,
    hostError,
    port,
    portSource,
    portExplicit,
    password,
    source,
    identity,
    cfgPaths,
    startup,
    env,
  };
}

/**
 * Full target resolution. `readFile(path)` is optional (file tunnel); it must
 * resolve to a UTF-8 string or null when the file does not exist.
 *
 * Returns `{ available, reason?, target?, identity }`; target is
 * `{ host, port, password, source, portSource, cfgPath }`.
 */
export async function resolveRconTarget(server, settings = {}, { readFile = null } = {}) {
  const base = resolveRconStatic(server, settings);
  if (base.hostError) {
    return { available: false, reason: base.hostError, identity: base.identity };
  }
  if (base.password) {
    return {
      available: true,
      identity: base.identity,
      target: {
        host: base.host,
        port: base.port,
        password: base.password,
        source: base.source,
        portSource: base.portSource,
        cfgPath: null,
      },
    };
  }

  if (typeof readFile === 'function') {
    for (const path of base.cfgPaths) {
      let text = null;
      try {
        text = await readFile(path);
      } catch {
        text = null;
      }
      if (!text) continue;
      const cfg = parseCfgRcon(text);
      if (!cfg.password) continue;
      const useCfgPort = !base.portExplicit && cfg.port;
      return {
        available: true,
        identity: base.identity,
        target: {
          host: base.host,
          port: useCfgPort ? cfg.port : base.port,
          password: cfg.password,
          source: 'server.cfg',
          portSource: useCfgPort ? 'server.cfg' : base.portSource,
          cfgPath: path,
        },
      };
    }
  }

  return {
    available: false,
    reason: 'не найден пароль RCON (укажите его в настройках или в server.cfg)',
    identity: base.identity,
  };
}

/** Human-readable source labels for transport API responses. */
export function sourceLabel(source) {
  switch (source) {
    case 'manual': return 'ручные настройки';
    case 'startup': return 'команда запуска';
    case 'env': return 'переменные окружения';
    case 'server.cfg': return 'server.cfg';
    case 'default': return 'по умолчанию';
    default: return 'неизвестно';
  }
}
