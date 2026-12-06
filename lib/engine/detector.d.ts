import { type DetectorConfig, type DetectorDecision, type DetectorPresetName, type SessionDetectorSnapshot, type StepEndEvent, type ToolEventInput, type UserMessageEvent } from '../types.js';
export declare const DETECTOR_PRESETS: Record<DetectorPresetName, DetectorConfig>;
export declare function createDetectorConfig(presetOrOverrides?: DetectorPresetName | Partial<DetectorConfig>): DetectorConfig;
/**
 * Computes character 2-gram Jaccard similarity in [0, 1] after stripping punctuation/whitespace.
 * Works uniformly across Chinese/CJK and ASCII mixed text without tokenizers or LLM calls.
 */
export declare function computeBigramJaccard(a: string, b: string): number;
export declare function buildToolSignature(tool: ToolEventInput): string;
export declare function isEffectiveWriteTool(tool: ToolEventInput, config: Pick<DetectorConfig, 'writeToolPattern' | 'writeToolExcludePattern'>): boolean;
export declare function isVerificationPassTool(tool: ToolEventInput, config: Pick<DetectorConfig, 'verificationCommandPattern'>): boolean;
export declare function isGuiTool(tool: ToolEventInput, config: Pick<DetectorConfig, 'guiToolPattern'>): boolean;
export declare class ObjectiveDetector {
    private config;
    private readonly sessions;
    constructor(presetOrOverrides?: DetectorPresetName | Partial<DetectorConfig>);
    getConfig(): Readonly<DetectorConfig>;
    /** Hot-updates detector thresholds or switches preset without dropping session state. */
    updateConfig(patch: DetectorPresetName | Partial<DetectorConfig>): Readonly<DetectorConfig>;
    private getOrCreateSession;
    getSnapshot(sessionId: string): SessionDetectorSnapshot | undefined;
    getAllSnapshots(): SessionDetectorSnapshot[];
    resetSession(sessionId: string): void;
    /**
     * Resets per-turn state and releases hysteresis lock ONLY when `sourceKind === 'user'`.
     * Synthetic messages (`dsh-ops:step-tail`, `runtime-context`, `model-selection`) are ignored.
     */
    onUserMessage(sessionId: string, event: UserMessageEvent): DetectorDecision;
    /** Buffers a tool result belonging to the active step before `onStepEnd` runs. */
    onToolResult(sessionId: string, tool: ToolEventInput, nowMs?: number): void;
    /**
     * Evaluates all 5 objective anti-thrash signals + positive decay + hysteresis lock
     * at the end of a top-level agent step.
     */
    onStepEnd(sessionId: string, event: StepEndEvent): DetectorDecision;
}
