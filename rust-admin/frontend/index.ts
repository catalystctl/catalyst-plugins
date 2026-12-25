/**
 * Rust Admin — frontend entry.
 * Registers the per-server Rust administration tab.
 */

import { createFrontendPlugin } from '@catalyst/plugin-sdk/frontend';
import type { FrontendTabConfig } from '@catalyst/plugin-sdk/frontend';
import { RustAdminTab } from './components';

// `templateFilter` is understood by Catalyst hosts that support per-template
// tab filtering (the same field cs16-admin uses). Older SDK typings omit it,
// so the tab object is widened locally — the host reads the property as-is.
type FilteredTabConfig = FrontendTabConfig & {
  templateFilter?: { namePattern?: string; env?: Record<string, string> };
};

const rustAdminTab: FilteredTabConfig = {
  id: 'rust-admin',
  label: 'Rust Admin',
  icon: 'Crosshair',
  component: RustAdminTab,
  location: 'server',
  order: 20,
  requiredPermissions: ['server.read'],
  // Only Rust game servers: template names such as "Rust", "Rust (Oxide)",
  // "Rust | uMod" or any other template whose name mentions Rust.
  templateFilter: {
    namePattern: 'rust',
  },
};

export default createFrontendPlugin({
  manifest: {
    name: 'rust-admin',
    version: '1.0.0',
    displayName: 'Rust Admin — панель администрирования Rust-серверов',
    description:
      'Администрирование Rust-серверов через WebRCON: живая консоль и чат, игроки, баны, время и погода, множители, Oxide/uMod, журнал и задачи по расписанию',
    author: 'Rust Admin',
  },
  tabs: [rustAdminTab],
});
