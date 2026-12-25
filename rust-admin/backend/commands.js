/**
 * Rust Admin — validated command builders and input normalisation.
 * Every function here is pure (no ctx) and throws an Error with a
 * user-readable (Russian) message when input is invalid.
 *
 * Raw console commands are restricted by a first-token allowlist plus
 * argument validation for Oxide and player commands. Dedicated endpoints use
 * the builders below, which quote free-text values safely.
 */

export const MAX_COMMAND_LENGTH = 1024;
export const MAX_MESSAGE_LENGTH = 256;
export const MAX_REASON_LENGTH = 128;
export const MAX_NAME_LENGTH = 64;
export const MAX_STEAM_ID = 17;
export const MIN_RCON_PORT = 1;
export const MAX_RCON_PORT = 65535;
export const DEFAULT_RESTART_SECONDS = 10;

export const STEAM_ID_RE = /^\d{17}$/;
export const PLUGIN_NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
export const GROUP_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const PERMISSION_RE = /^[A-Za-z0-9_.*:-]{1,128}$/;
export const OXIDE_TARGET_RE = /^[A-Za-z0-9_.\-[\]]{1,64}$/;

/** First tokens accepted from the raw console box. */
export const ALLOWED_COMMANDS = new Set([
  // Native Rust admin / diagnostics.
  'serverinfo', 'playerlist', 'banlistex', 'banlist', 'status',
  'say', 'kick', 'kickall', 'banid', 'ban', 'unban',
  'mute', 'unmute',
  'server.save', 'server.writecfg', 'save',
  'restart', 'shutdown', 'quit',
  'env.time', 'env.progresstime',
  'weather.rain', 'weather.fog', 'weather.clouds', 'weather.wind', 'weather.thunder',
  'server.pve', 'server.radiation', 'server.stability',
  'server.hostname', 'server.description', 'server.maxplayers', 'server.saveinterval', 'server.tickrate',
  'decay.scale', 'decay.upkeep', 'hackablelockedcrate.requiredhackseconds',
  // Oxide / uMod.
  'oxide.version', 'oxide.plugins', 'oxide.reload', 'oxide.load', 'oxide.unload',
  'oxide.grant', 'oxide.revoke', 'oxide.show', 'oxide.group', 'oxide.usergroup',
]);

/** Cvars settable through the dedicated endpoint: cvar → validator kind. */
export const ALLOWED_CVARS = new Map([
  ['server.pve', { type: 'bool' }],
  ['server.radiation', { type: 'bool' }],
  ['server.stability', { type: 'bool' }],
  ['decay.scale', { type: 'number', min: 0, max: 100 }],
  ['decay.upkeep', { type: 'bool' }],
  ['decay.upkeep_period_minutes', { type: 'int', min: 1, max: 10080 }],
  ['server.saveinterval', { type: 'int', min: 10, max: 3600 }],
  ['server.tickrate', { type: 'int', min: 10, max: 100 }],
  ['hackablelockedcrate.requiredhackseconds', { type: 'int', min: 1, max: 3600 }],
  ['server.maxplayers', { type: 'int', min: 1, max: 1000 }],
  ['server.hostname', { type: 'string', max: 64 }],
  ['server.description', { type: 'string', max: 128 }],
]);

export const WEATHER_TYPES = new Set(['rain', 'fog', 'clouds', 'wind', 'thunder']);

export const TASK_ACTIONS = new Set(['say', 'save', 'writecfg', 'restart', 'oxide_reload']);

export function firstToken(command) {
  return String(command ?? '').trim().split(/\s+/)[0] || '';
}

function stripControl(value) {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');
}

/** Collapse control characters and make a value safe to place inside double quotes. */
function quoted(value, max, { label = 'значение', required = false, fallback = '' } = {}) {
  let clean = stripControl(value).replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '/').replace(/"/g, "'");
  clean = clean.replace(/\s+/g, ' ').trim();
  if (clean.length > max) clean = clean.slice(0, max).trim();
  if (!clean) {
    if (required) throw new Error(`${label}: значение обязательно`);
    clean = fallback;
  }
  return clean;
}

export function normalizeSteamId(input) {
  const raw = String(input ?? '').trim();
  if (!STEAM_ID_RE.test(raw)) throw new Error('некорректный SteamID (ожидается 17 цифр)');
  return raw;
}

export function normalizePluginName(input, { allowWildcard = false } = {}) {
  const raw = String(input ?? '').trim();
  if (allowWildcard && raw === '*') return '*';
  if (!PLUGIN_NAME_RE.test(raw)) {
    throw new Error('некорректное имя плагина (латинские буквы, цифры и _, до 64 символов, без .cs)');
  }
  return raw;
}

export function normalizeGroupName(input) {
  const raw = String(input ?? '').trim();
  if (!GROUP_NAME_RE.test(raw)) throw new Error('некорректное имя группы (латинские буквы, цифры, _ . -, до 64 символов)');
  return raw;
}

export function normalizePermission(input) {
  const raw = String(input ?? '').trim();
  if (!PERMISSION_RE.test(raw)) throw new Error('некорректное право (латинские буквы, цифры, _ . * : -, до 128 символов)');
  return raw;
}

export function normalizeOxideTarget(input) {
  const raw = String(input ?? '').trim();
  if (!OXIDE_TARGET_RE.test(raw)) {
    throw new Error('некорректная цель (SteamID или имя пользователя без пробелов / имя группы)');
  }
  return raw;
}

export function normalizeBoolean(input, label = 'значение') {
  if (typeof input === 'boolean') return input;
  const raw = String(input ?? '').trim().toLowerCase();
  if (['true', '1', 'on', 'yes', 'да', 'вкл'].includes(raw)) return true;
  if (['false', '0', 'off', 'no', 'нет', 'выкл'].includes(raw)) return false;
  throw new Error(`${label}: ожидается true или false`);
}

export function normalizeRestartSeconds(input, fallback = DEFAULT_RESTART_SECONDS) {
  if (input === undefined || input === null || input === '') return fallback;
  const n = Number(input);
  if (!Number.isFinite(n) || n < 0 || n > 3600) {
    throw new Error('задержка перезапуска должна быть числом от 0 до 3600 секунд');
  }
  return Math.floor(n);
}

export function normalizeDays(input, { required = false } = {}) {
  if (input === undefined || input === null || input === '') {
    if (required) throw new Error('укажите срок бана в днях (1–3650)');
    return null;
  }
  const n = Number(input);
  if (!Number.isFinite(n) || n < 1 || n > 3650) {
    throw new Error('срок бана должен быть от 1 до 3650 дней');
  }
  return Math.floor(n);
}

function validateOxideArgs(token, args) {
  const rest = args.join(' ');
  const need = (count, usage) => {
    if (args.length !== count) throw new Error(`формат команды: ${usage}`);
  };
  switch (token) {
    case 'oxide.reload':
      need(1, 'oxide.reload <имя_плагина|*>');
      normalizePluginName(args[0], { allowWildcard: true });
      return;
    case 'oxide.load':
    case 'oxide.unload':
      need(1, `${token} <имя_плагина>`);
      normalizePluginName(args[0]);
      return;
    case 'oxide.grant':
    case 'oxide.revoke': {
      need(3, `${token} <user|group> <имя|SteamID> <право>`);
      const kind = args[0].toLowerCase();
      if (kind !== 'user' && kind !== 'group') throw new Error(`формат команды: ${token} <user|group> <имя|SteamID> <право>`);
      normalizeOxideTarget(args[1]);
      normalizePermission(args[2]);
      return;
    }
    case 'oxide.show':
      need(1, 'oxide.show <groups|perms>');
      if (!['groups', 'perms', 'permissions'].includes(args[0].toLowerCase())) {
        throw new Error('формат команды: oxide.show <groups|perms>');
      }
      return;
    case 'oxide.group': {
      if (args.length < 2) throw new Error('формат команды: oxide.group <add|remove|set|parent> <группа> [...]');
      const op = args[0].toLowerCase();
      if (!['add', 'remove', 'set', 'parent'].includes(op)) {
        throw new Error('формат команды: oxide.group <add|remove|set|parent> <группа> [...]');
      }
      normalizeGroupName(args[1]);
      if (op === 'add' || op === 'set') {
        if (args.length > 4) throw new Error('формат команды: oxide.group add <группа> [название] [ранг]');
      } else if (args.length !== 2 && !(op === 'parent' && args.length === 3)) {
        throw new Error(`формат команды: oxide.group ${op} <группа>`);
      }
      if (op === 'parent') normalizeGroupName(args[2]);
      return;
    }
    case 'oxide.usergroup':
      need(3, 'oxide.usergroup <add|remove> <SteamID|имя> <группа>');
      if (!['add', 'remove'].includes(args[0].toLowerCase())) {
        throw new Error('формат команды: oxide.usergroup <add|remove> <SteamID|имя> <группа>');
      }
      normalizeOxideTarget(args[1]);
      normalizeGroupName(args[2]);
      return;
    default:
      // Remaining Oxide tokens are handled by the generic allowlist only.
      if (rest.length > 512) throw new Error('слишком длинные аргументы команды');
  }
}

/**
 * Validate a raw console command. The first token must be allowlisted and
 * shell/multi-command metacharacters are rejected. Returns the trimmed command.
 */
export function validateCommand(command) {
  if (typeof command !== 'string') throw new Error('команда должна быть строкой');
  const clean = command.trim();
  if (!clean) throw new Error('команда не указана');
  if (clean.length > MAX_COMMAND_LENGTH) throw new Error(`команда длиннее ${MAX_COMMAND_LENGTH} символов`);
  if (/[\r\n\0]/.test(clean)) throw new Error('команда не должна содержать переводы строк');
  if (/[;`|&$<>]/.test(clean)) throw new Error('команда содержит недопустимые символы (; ` | & $ < >)');
  const token = firstToken(clean);
  if (!ALLOWED_COMMANDS.has(token)) throw new Error(`команда не разрешена: ${token || '(пусто)'}`);
  const args = clean.slice(token.length).trim().split(/\s+/).filter(Boolean);
  if (token.startsWith('oxide.')) validateOxideArgs(token, args);
  if (token === 'kick' || token === 'banid' || token === 'unban' || token === 'mute' || token === 'unmute') {
    if (args.length < 1) throw new Error(`формат команды: ${token} <SteamID> [...]`);
    if (token !== 'kick' || !/^".*"$/.test(clean.slice(token.length).trim())) {
      const candidate = args[0].replace(/^"|"$/g, '');
      if (token !== 'kick' && !STEAM_ID_RE.test(candidate)) throw new Error(`формат команды: ${token} <SteamID из 17 цифр>`);
    }
  }
  if (/^(env\.time|weather\.|server\.pve|server\.radiation|server\.stability|decay\.|server\.maxplayers|server\.saveinterval|server\.tickrate|hackablelockedcrate\.)/.test(token)) {
    if (args.length < 1) throw new Error(`формат команды: ${token} <значение>`);
  }
  return clean;
}

export function buildSay(message) {
  const clean = quoted(message, MAX_MESSAGE_LENGTH, { label: 'сообщение', required: true });
  return `say "${clean}"`;
}

export function buildKick({ steamId, reason = '' } = {}) {
  const id = normalizeSteamId(steamId);
  const cleanReason = quoted(reason, MAX_REASON_LENGTH, { label: 'причина', fallback: 'Кикнут администратором' });
  return `kick ${id} "${cleanReason}"`;
}

export function buildBan({ steamId, name = '', reason = '', days = null } = {}) {
  const id = normalizeSteamId(steamId);
  const cleanName = quoted(name, MAX_NAME_LENGTH, { label: 'имя игрока', fallback: id });
  const cleanReason = quoted(reason, MAX_REASON_LENGTH, { label: 'причина', fallback: 'Забанен администратором' });
  const d = normalizeDays(days);
  return `banid ${id} "${cleanName}" "${cleanReason}"${d ? ` ${d}d` : ''}`;
}

export function buildUnban({ steamId } = {}) {
  return `unban ${normalizeSteamId(steamId)}`;
}

export function buildMute({ steamId, muted = true } = {}) {
  const id = normalizeSteamId(steamId);
  return `${muted ? 'mute' : 'unmute'} ${id}`;
}

export function buildSave() {
  return 'server.save';
}

export function buildWriteCfg() {
  return 'server.writecfg';
}

export function buildRestart(seconds) {
  return `restart ${normalizeRestartSeconds(seconds, DEFAULT_RESTART_SECONDS)}`;
}

export function buildEnvTime(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 24) throw new Error('время сервера должно быть от 0 до 24');
  const rounded = Math.round(n * 100) / 100;
  return `env.time ${rounded}`;
}

export function buildProgressTime(enabled) {
  return `env.progresstime ${normalizeBoolean(enabled, 'течение времени') ? 'true' : 'false'}`;
}

export function buildWeather(type, value) {
  const t = String(type ?? '').trim().toLowerCase();
  if (!WEATHER_TYPES.has(t)) throw new Error('тип погоды должен быть rain, fog, clouds, wind или thunder');
  const n = Number(value);
  if (!Number.isFinite(n) || (n !== -1 && (n < 0 || n > 1))) {
    throw new Error('значение погоды должно быть от 0 до 1 (или -1 — авто)');
  }
  const rounded = n === -1 ? -1 : Math.round(n * 100) / 100;
  return `weather.${t} ${rounded}`;
}

/** Validate and build `cvar value` for the rate/settings endpoint. */
export function buildCvar(cvar, value) {
  const name = String(cvar ?? '').trim();
  const def = ALLOWED_CVARS.get(name);
  if (!def) throw new Error(`cvar не разрешён: ${name || '(пусто)'}`);
  if (def.type === 'bool') {
    return `${name} ${normalizeBoolean(value, name) ? 'true' : 'false'}`;
  }
  if (def.type === 'string') {
    const clean = quoted(value, def.max ?? 128, { label: name, required: true });
    return `${name} "${clean}"`;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name}: ожидается число`);
  if (def.type === 'int' && !Number.isInteger(n)) throw new Error(`${name}: ожидается целое число`);
  if (n < def.min || n > def.max) throw new Error(`${name}: допустимое значение от ${def.min} до ${def.max}`);
  return `${name} ${n}`;
}

export function buildOxideReload(name) {
  return `oxide.reload ${normalizePluginName(name, { allowWildcard: true })}`;
}

export function buildOxideLoad(name) {
  return `oxide.load ${normalizePluginName(name)}`;
}

export function buildOxideUnload(name) {
  return `oxide.unload ${normalizePluginName(name)}`;
}

export function buildOxideGrant({ op, kind, target, permission } = {}) {
  const operation = String(op ?? '').trim().toLowerCase();
  if (operation !== 'grant' && operation !== 'revoke') throw new Error('операция должна быть grant или revoke');
  const k = String(kind ?? '').trim().toLowerCase();
  if (k !== 'user' && k !== 'group') throw new Error('тип цели должен быть user или group');
  const cleanTarget = k === 'group' ? normalizeGroupName(target) : normalizeOxideTarget(target);
  const perm = normalizePermission(permission);
  return `oxide.${operation} ${k} ${cleanTarget} ${perm}`;
}

export function buildOxideShow(what) {
  const w = String(what ?? '').trim().toLowerCase();
  if (w === 'groups') return 'oxide.show groups';
  if (w === 'perms' || w === 'permissions') return 'oxide.show perms';
  throw new Error('формат команды: oxide.show <groups|perms>');
}

export function buildOxideGroup({ op, name } = {}) {
  const operation = String(op ?? '').trim().toLowerCase();
  if (operation !== 'add' && operation !== 'remove') throw new Error('операция должна быть add или remove');
  return `oxide.group ${operation} ${normalizeGroupName(name)}`;
}

export function buildOxideUserGroup({ op, userId, group } = {}) {
  const operation = String(op ?? '').trim().toLowerCase();
  if (operation !== 'add' && operation !== 'remove') throw new Error('операция должна быть add или remove');
  return `oxide.usergroup ${operation} ${normalizeOxideTarget(userId)} ${normalizeGroupName(group)}`;
}

// ── Scheduled tasks ────────────────────────────────────────────────────────

export function normalizeCron(input) {
  const raw = String(input ?? '').trim().replace(/\s+/g, ' ');
  if (!raw) throw new Error('cron-выражение обязательно');
  if (raw.length > 100) throw new Error('cron-выражение слишком длинное');
  const fields = raw.split(' ');
  if (fields.length !== 5 && fields.length !== 6) {
    throw new Error('cron-выражение должно состоять из 5 (или 6) полей, например: */5 * * * *');
  }
  for (const field of fields) {
    if (!/^[0-9*/,\-?LW#]+$/i.test(field)) throw new Error('cron-выражение содержит недопустимые символы');
  }
  return raw;
}

export function normalizeTaskName(input) {
  const clean = quoted(input, 64, { label: 'название задачи', required: true });
  return clean;
}

/**
 * Validate a complete task definition and return the stored fields.
 * {
 *   name, cron, action: 'say'|'save'|'writecfg'|'restart'|'oxide_reload',
 *   message?, seconds?, enabled
 * }
 */
export function normalizeTaskInput(input = {}) {
  const name = normalizeTaskName(input.name);
  const cron = normalizeCron(input.cron);
  const action = String(input.action ?? '').trim().toLowerCase();
  if (!TASK_ACTIONS.has(action)) {
    throw new Error('действие задачи должно быть say, save, writecfg, restart или oxide_reload');
  }
  let message = null;
  let seconds = null;
  if (action === 'say') {
    message = quoted(input.message, MAX_MESSAGE_LENGTH, { label: 'сообщение', required: true });
  } else if (action === 'restart') {
    seconds = normalizeRestartSeconds(input.seconds ?? DEFAULT_RESTART_SECONDS, DEFAULT_RESTART_SECONDS);
  }
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  return { name, cron, action, message, seconds, enabled };
}

/** Build the RCON command for a stored task at execution time. */
export function buildTaskCommand(task) {
  switch (task.action) {
    case 'say': return buildSay(task.message);
    case 'save': return buildSave();
    case 'writecfg': return buildWriteCfg();
    case 'restart': return buildRestart(task.seconds ?? DEFAULT_RESTART_SECONDS);
    case 'oxide_reload': return 'oxide.reload *';
    default: throw new Error(`неизвестное действие задачи: ${task.action}`);
  }
}
