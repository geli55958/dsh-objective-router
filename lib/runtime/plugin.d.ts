import type { IncomingMessage, ServerResponse } from 'node:http';
import z from '@deepseek-ai/schemastery';
import { type FetchLike, type SettingsServiceLike } from '../adapters/workbuddy-bridge.js';
import { type DetectorPresetName, type RouterTier, type RoutingTiersConfig, type WorkBuddyRegion } from '../types.js';
export declare const PLUGIN_NAME = "dsh-objective-router";
export declare const RUNTIME_PATH = "/plugins/dsh-objective-router/runtime";
export declare const ACTION_PATH = "/plugins/dsh-objective-router/action";
export interface AuditLogEntry {
    atMs: number;
    kind: 'route' | 'escalate' | 'quota' | 'pool' | 'action' | 'error';
    sessionId?: string;
    fromTier?: RouterTier;
    toTier?: RouterTier;
    score?: number;
    provider?: string;
    model?: string;
    reasons: string[];
    message: string;
}
export interface DetectorSettingsShape {
    preset: DetectorPresetName;
    jaccardThreshold: number;
    readOnlyStreakThreshold: number;
    guiSpinThreshold: number;
    maxTurnDurationSec: number;
    escalateToL2Score: number;
    escalateToL3Score: number;
    enableL3: boolean;
    writeToolPattern: string;
}
export interface ObjectiveRouterPluginConfig {
    enabled: boolean;
    autoRotatePool: boolean;
    excludedPresets: string[];
    routeSubagents: boolean;
    tiers: RoutingTiersConfig;
    detector: DetectorSettingsShape;
    accountLimits: Record<WorkBuddyRegion, Record<string, number>>;
    hardBudgetStopEnabled: boolean;
}
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    autoRotatePool: z<boolean, boolean, "volatile-defined">;
    excludedPresets: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
    routeSubagents: z<boolean, boolean, "volatile-defined">;
    tiers: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        L1: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L2: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L3: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        L1: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L2: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L3: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
    }>>>, "volatile-defined">;
    detector: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        preset: z<"conservative" | "balanced" | "sensitive", "conservative" | "balanced" | "sensitive", "defined">;
        jaccardThreshold: z<number, number, "defined">;
        readOnlyStreakThreshold: z<number, number, "defined">;
        guiSpinThreshold: z<number, number, "defined">;
        maxTurnDurationSec: z<number, number, "defined">;
        escalateToL2Score: z<number, number, "defined">;
        escalateToL3Score: z<number, number, "defined">;
        enableL3: z<boolean, boolean, "defined">;
        writeToolPattern: z<string, string, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        preset: z<"conservative" | "balanced" | "sensitive", "conservative" | "balanced" | "sensitive", "defined">;
        jaccardThreshold: z<number, number, "defined">;
        readOnlyStreakThreshold: z<number, number, "defined">;
        guiSpinThreshold: z<number, number, "defined">;
        maxTurnDurationSec: z<number, number, "defined">;
        escalateToL2Score: z<number, number, "defined">;
        escalateToL3Score: z<number, number, "defined">;
        enableL3: z<boolean, boolean, "defined">;
        writeToolPattern: z<string, string, "defined">;
    }>>>, "volatile-defined">;
    accountLimits: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        cn: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
        global: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        cn: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
        global: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
    }>>>, "volatile-defined">;
    hardBudgetStopEnabled: z<boolean, boolean, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    autoRotatePool: z<boolean, boolean, "volatile-defined">;
    excludedPresets: z<NoInfer<string[]>, NoInfer<string[]>, "volatile-defined">;
    routeSubagents: z<boolean, boolean, "volatile-defined">;
    tiers: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        L1: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L2: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L3: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        L1: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L2: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
        L3: z<Schemastery.ObjectS<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, Schemastery.ObjectT<NoInfer<{
            tier: z<"L1" | "L2" | "L3", "L1" | "L2" | "L3", "defined">;
            primary: z<Schemastery.ObjectS<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>, "defined">;
            fallbacks: z<({
                provider?: string | null | undefined;
                model?: string | null | undefined;
                reasoningEffort?: string | null | undefined;
                creditMultiplier?: number | null | undefined;
            } & import("@deepseek-ai/cosmokit").Dict)[], Schemastery.ObjectT<NoInfer<{
                provider: z<string, string, "defined">;
                model: z<string, string, "defined">;
                reasoningEffort: z<string, string, "plain">;
                creditMultiplier: z<number, number, "plain">;
            }>>[], "defined">;
        }>>, "defined">;
    }>>>, "volatile-defined">;
    detector: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        preset: z<"conservative" | "balanced" | "sensitive", "conservative" | "balanced" | "sensitive", "defined">;
        jaccardThreshold: z<number, number, "defined">;
        readOnlyStreakThreshold: z<number, number, "defined">;
        guiSpinThreshold: z<number, number, "defined">;
        maxTurnDurationSec: z<number, number, "defined">;
        escalateToL2Score: z<number, number, "defined">;
        escalateToL3Score: z<number, number, "defined">;
        enableL3: z<boolean, boolean, "defined">;
        writeToolPattern: z<string, string, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        preset: z<"conservative" | "balanced" | "sensitive", "conservative" | "balanced" | "sensitive", "defined">;
        jaccardThreshold: z<number, number, "defined">;
        readOnlyStreakThreshold: z<number, number, "defined">;
        guiSpinThreshold: z<number, number, "defined">;
        maxTurnDurationSec: z<number, number, "defined">;
        escalateToL2Score: z<number, number, "defined">;
        escalateToL3Score: z<number, number, "defined">;
        enableL3: z<boolean, boolean, "defined">;
        writeToolPattern: z<string, string, "defined">;
    }>>>, "volatile-defined">;
    accountLimits: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        cn: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
        global: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        cn: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
        global: z<import("@deepseek-ai/cosmokit").Dict<number, string>, import("@deepseek-ai/cosmokit").Dict<number, string>, "defined">;
    }>>>, "volatile-defined">;
    hardBudgetStopEnabled: z<boolean, boolean, "volatile-defined">;
}>>, "plain">;
export interface AgentLike {
    ctx?: unknown;
    session: {
        id: string;
        header?: {
            origin?: string;
            agentPreset?: string;
        };
    };
    model?: {
        current(): Readonly<{
            provider: string;
            model: string;
            reasoningEffort?: string;
        }> | undefined;
        select(selection: Readonly<{
            provider: string;
            model: string;
            reasoningEffort?: string;
        }>): void;
    };
}
export interface LlmServiceLike {
    resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<{
        provider: string;
        id: string;
        name?: string;
        reasoning?: {
            efforts: Array<{
                id: string;
            }>;
            defaultEffort?: string;
        };
    }>;
}
export interface WebServerServiceLike {
    port?: number;
    host?: string;
    protocol?: string;
    getOrigin(): string;
    register(route: {
        kind: 'exact' | 'prefix';
        path: string;
        handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
    }): () => void;
}
export interface CommandsServiceLike {
    register(definition: {
        name: string;
        description: string;
        input?: {
            hint: string;
        };
        handler: (invocation: {
            commandId: string;
            agent: AgentLike;
            rawInput: string;
            signal: AbortSignal;
        }) => {
            kind: 'success';
            text?: string;
        } | {
            kind: 'error';
            text: string;
        } | Promise<any>;
    }): () => void;
}
export interface DshPluginContext {
    settings: SettingsServiceLike & {
        configure(presentation: {
            auto?: boolean;
        }): () => void;
    };
    llm: LlmServiceLike;
    logger?: {
        info?: (msg: string, ...args: unknown[]) => void;
        warn?: (msg: string, ...args: unknown[]) => void;
        debug?: (msg: string, ...args: unknown[]) => void;
    };
    effect(callback: () => (() => void) | void, label?: string): () => void;
    on(event: string, listener: (...args: any[]) => any): () => void;
    get(serviceName: string): any;
    inject(deps: string[], callback: (subCtx: DshPluginContext) => void): () => void;
}
export interface ApplyRuntimeOptions {
    dshHomeDir?: string;
    ledgerFilePath?: string;
    fetchImpl?: FetchLike;
}
export declare function applyObjectiveRouter(ctx: DshPluginContext, rawConfig: unknown, runtimeOptions?: ApplyRuntimeOptions): void;
