export * from './types.js';
export * from './engine/detector.js';
export * from './engine/quota-ledger.js';
export * from './adapters/ledger-store.js';
export * from './adapters/workbuddy-bridge.js';
export {
  ACTION_PATH,
  Config,
  PLUGIN_NAME as name,
  RUNTIME_PATH,
  applyObjectiveRouter as apply,
  type AgentLike,
  type ApplyRuntimeOptions,
  type AuditLogEntry,
  type CommandsServiceLike,
  type DetectorSettingsShape,
  type DshPluginContext,
  type LlmServiceLike,
  type ObjectiveRouterPluginConfig,
  type WebServerServiceLike,
} from './runtime/plugin.js';

export const inject = ['settings', 'llm'] as const;
