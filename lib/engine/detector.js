import { computeNonCacheReadTokens, } from '../types.js';
const DEFAULT_WRITE_TOOL_PATTERN = /write|edit|patch|apply|create|replace|save|delete|rename/i;
const DEFAULT_WRITE_TOOL_EXCLUDE_PATTERN = /(^|[_-])(create_session|fork_session|new_session|session_create)($|[_-])/i;
const DEFAULT_VERIFICATION_COMMAND_PATTERN = /\b(npm(\.cmd)?\s+(run\s+)?(test|build|check|lint)|pnpm\s+(test|build)|yarn\s+(test|build)|node\s+--test|vitest|jest|pytest|cargo\s+test|go\s+test|tsc\b)\b/i;
export const DETECTOR_PRESETS = {
    conservative: {
        preset: 'conservative',
        jaccardWindowSize: 3,
        jaccardThreshold: 0.48,
        minTextLengthForJaccard: 14,
        weightSemanticRepetition: 20,
        readOnlyStreakThreshold: 4,
        weightReadOnlySpin: 10,
        weightSingleToolMicroStep: 5,
        toolErrorStreakThreshold: 3,
        weightConsecutiveToolErrors: 20,
        weightDuplicateToolCall: 14,
        toolSignatureWindowSize: 8,
        maxTurnDurationMs: 180_000,
        weightTurnDurationExceeded: 18,
        maxStepsWithoutWrite: 8,
        weightStepCapExceeded: 22,
        maxNoWriteTokens: 60_000,
        weightTokenBloat: 22,
        decayOnEffectiveWrite: 40,
        decayOnVerificationPass: 30,
        escalateToL2Score: 85,
        escalateToL3Score: 165,
        enableL3: true,
        writeToolPattern: DEFAULT_WRITE_TOOL_PATTERN,
        writeToolExcludePattern: DEFAULT_WRITE_TOOL_EXCLUDE_PATTERN,
        verificationCommandPattern: DEFAULT_VERIFICATION_COMMAND_PATTERN,
    },
    balanced: {
        preset: 'balanced',
        jaccardWindowSize: 3,
        jaccardThreshold: 0.42,
        minTextLengthForJaccard: 12,
        weightSemanticRepetition: 22,
        readOnlyStreakThreshold: 3,
        weightReadOnlySpin: 12,
        weightSingleToolMicroStep: 6,
        toolErrorStreakThreshold: 2,
        weightConsecutiveToolErrors: 22,
        weightDuplicateToolCall: 16,
        toolSignatureWindowSize: 8,
        maxTurnDurationMs: 120_000,
        weightTurnDurationExceeded: 20,
        maxStepsWithoutWrite: 6,
        weightStepCapExceeded: 24,
        maxNoWriteTokens: 40_000,
        weightTokenBloat: 24,
        decayOnEffectiveWrite: 35,
        decayOnVerificationPass: 25,
        escalateToL2Score: 65,
        escalateToL3Score: 135,
        enableL3: true,
        writeToolPattern: DEFAULT_WRITE_TOOL_PATTERN,
        writeToolExcludePattern: DEFAULT_WRITE_TOOL_EXCLUDE_PATTERN,
        verificationCommandPattern: DEFAULT_VERIFICATION_COMMAND_PATTERN,
    },
    sensitive: {
        preset: 'sensitive',
        jaccardWindowSize: 3,
        jaccardThreshold: 0.36,
        minTextLengthForJaccard: 10,
        weightSemanticRepetition: 24,
        readOnlyStreakThreshold: 2,
        weightReadOnlySpin: 15,
        weightSingleToolMicroStep: 8,
        toolErrorStreakThreshold: 2,
        weightConsecutiveToolErrors: 26,
        weightDuplicateToolCall: 18,
        toolSignatureWindowSize: 8,
        maxTurnDurationMs: 90_000,
        weightTurnDurationExceeded: 22,
        maxStepsWithoutWrite: 4,
        weightStepCapExceeded: 26,
        maxNoWriteTokens: 25_000,
        weightTokenBloat: 26,
        decayOnEffectiveWrite: 30,
        decayOnVerificationPass: 20,
        escalateToL2Score: 45,
        escalateToL3Score: 100,
        enableL3: true,
        writeToolPattern: DEFAULT_WRITE_TOOL_PATTERN,
        writeToolExcludePattern: DEFAULT_WRITE_TOOL_EXCLUDE_PATTERN,
        verificationCommandPattern: DEFAULT_VERIFICATION_COMMAND_PATTERN,
    },
};
export function createDetectorConfig(presetOrOverrides = 'balanced') {
    if (typeof presetOrOverrides === 'string') {
        return { ...DETECTOR_PRESETS[presetOrOverrides] };
    }
    const presetName = presetOrOverrides.preset ?? 'balanced';
    return {
        ...DETECTOR_PRESETS[presetName],
        ...presetOrOverrides,
        preset: presetName,
    };
}
function compileRegex(pattern) {
    if (pattern === undefined)
        return undefined;
    if (pattern instanceof RegExp) {
        return new RegExp(pattern.source, pattern.flags.replace(/g/g, ''));
    }
    return new RegExp(pattern, 'i');
}
function normalizeTextForBigrams(text) {
    return text.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
}
function buildBigrams(normalized) {
    const grams = new Set();
    if (normalized.length < 2) {
        if (normalized.length === 1)
            grams.add(normalized);
        return grams;
    }
    for (let i = 0; i < normalized.length - 1; i += 1) {
        grams.add(normalized.slice(i, i + 2));
    }
    return grams;
}
/**
 * Computes character 2-gram Jaccard similarity in [0, 1] after stripping punctuation/whitespace.
 * Works uniformly across Chinese/CJK and ASCII mixed text without tokenizers or LLM calls.
 */
export function computeBigramJaccard(a, b) {
    const normA = normalizeTextForBigrams(a);
    const normB = normalizeTextForBigrams(b);
    if (normA.length === 0 || normB.length === 0)
        return 0;
    const setA = buildBigrams(normA);
    const setB = buildBigrams(normB);
    if (setA.size === 0 || setB.size === 0)
        return 0;
    let intersection = 0;
    for (const gram of setA) {
        if (setB.has(gram))
            intersection += 1;
    }
    const union = setA.size + setB.size - intersection;
    return union === 0 ? 0 : intersection / union;
}
function canonicalizeValue(value) {
    if (value === null || typeof value !== 'object')
        return value;
    if (Array.isArray(value))
        return value.map(canonicalizeValue);
    const record = value;
    const sorted = {};
    for (const key of Object.keys(record).sort()) {
        sorted[key] = canonicalizeValue(record[key]);
    }
    return sorted;
}
export function buildToolSignature(tool) {
    let rawArgs = tool.arguments;
    if (typeof rawArgs === 'string') {
        const trimmed = rawArgs.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                rawArgs = JSON.parse(trimmed);
            }
            catch {
                rawArgs = trimmed;
            }
        }
        else {
            rawArgs = trimmed;
        }
    }
    const serialized = rawArgs === undefined ? '' : JSON.stringify(canonicalizeValue(rawArgs)) ?? '';
    return `${tool.toolName}:${serialized}`;
}
export function isEffectiveWriteTool(tool, config) {
    if (!tool.isTopLevel || tool.isError)
        return false;
    const writeRegex = compileRegex(config.writeToolPattern);
    if (!writeRegex || !writeRegex.test(tool.toolName))
        return false;
    const excludeRegex = compileRegex(config.writeToolExcludePattern);
    if (excludeRegex && excludeRegex.test(tool.toolName))
        return false;
    return true;
}
function serializeArgsText(args) {
    if (args === undefined || args === null)
        return '';
    if (typeof args === 'string')
        return args;
    try {
        return JSON.stringify(args);
    }
    catch {
        return String(args);
    }
}
export function isVerificationPassTool(tool, config) {
    if (!tool.isTopLevel || tool.isError)
        return false;
    const verifyRegex = compileRegex(config.verificationCommandPattern);
    if (!verifyRegex)
        return false;
    if (verifyRegex.test(tool.toolName))
        return true;
    const argsText = serializeArgsText(tool.arguments);
    return verifyRegex.test(argsText);
}
function toSnapshot(state) {
    return {
        sessionId: state.sessionId,
        currentTier: state.currentTier,
        hysteresisLocked: state.hysteresisLocked,
        thrashScore: state.thrashScore,
        turnIndex: state.turnIndex,
        turnStartedAtMs: state.turnStartedAtMs,
        lastStepAtMs: state.lastStepAtMs,
        topLevelSteps: state.topLevelSteps,
        subCallCount: state.subCallCount,
        consecutiveReadOnlySteps: state.consecutiveReadOnlySteps,
        consecutiveToolErrorSteps: state.consecutiveToolErrorSteps,
        effectiveWriteCount: state.effectiveWriteCount,
        verificationPassCount: state.verificationPassCount,
        totalNoWriteTokens: state.totalNoWriteTokens,
        recentAssistantTexts: [...state.recentAssistantTexts],
        recentToolSignatures: [...state.recentToolSignatures],
    };
}
function createInitialState(sessionId, nowMs) {
    return {
        sessionId,
        currentTier: 'L1',
        hysteresisLocked: false,
        thrashScore: 0,
        turnIndex: 0,
        turnStartedAtMs: nowMs,
        lastStepAtMs: nowMs,
        topLevelSteps: 0,
        subCallCount: 0,
        consecutiveReadOnlySteps: 0,
        consecutiveToolErrorSteps: 0,
        effectiveWriteCount: 0,
        verificationPassCount: 0,
        totalNoWriteTokens: 0,
        recentAssistantTexts: [],
        recentToolSignatures: [],
        pendingTools: [],
        durationPenaltyApplied: false,
    };
}
export class ObjectiveDetector {
    config;
    sessions = new Map();
    constructor(presetOrOverrides = 'balanced') {
        this.config = createDetectorConfig(presetOrOverrides);
    }
    getConfig() {
        return { ...this.config };
    }
    /** Hot-updates detector thresholds or switches preset without dropping session state. */
    updateConfig(patch) {
        if (typeof patch === 'string') {
            this.config = createDetectorConfig(patch);
        }
        else if (patch.preset && patch.preset !== this.config.preset) {
            this.config = {
                ...DETECTOR_PRESETS[patch.preset],
                ...patch,
                preset: patch.preset,
            };
        }
        else {
            this.config = {
                ...this.config,
                ...patch,
            };
        }
        return this.getConfig();
    }
    getOrCreateSession(sessionId, nowMs) {
        let state = this.sessions.get(sessionId);
        if (!state) {
            state = createInitialState(sessionId, nowMs);
            this.sessions.set(sessionId, state);
        }
        return state;
    }
    getSnapshot(sessionId) {
        const state = this.sessions.get(sessionId);
        return state ? toSnapshot(state) : undefined;
    }
    getAllSnapshots() {
        return [...this.sessions.values()].map(toSnapshot);
    }
    resetSession(sessionId) {
        this.sessions.delete(sessionId);
    }
    /**
     * Resets per-turn state and releases hysteresis lock ONLY when `sourceKind === 'user'`.
     * Synthetic messages (`dsh-ops:step-tail`, `runtime-context`, `model-selection`) are ignored.
     */
    onUserMessage(sessionId, event) {
        const nowMs = event.nowMs ?? Date.now();
        const state = this.getOrCreateSession(sessionId, nowMs);
        if (event.sourceKind !== 'user') {
            return {
                action: 'stay',
                fromTier: state.currentTier,
                toTier: state.currentTier,
                score: state.thrashScore,
                reasons: [`ignored_synthetic_message:${event.sourceKind}`],
                snapshot: toSnapshot(state),
            };
        }
        const prevTier = state.currentTier;
        state.currentTier = 'L1';
        state.hysteresisLocked = false;
        state.thrashScore = 0;
        state.turnIndex += 1;
        state.turnStartedAtMs = nowMs;
        state.lastStepAtMs = nowMs;
        state.topLevelSteps = 0;
        state.subCallCount = 0;
        state.consecutiveReadOnlySteps = 0;
        state.consecutiveToolErrorSteps = 0;
        state.effectiveWriteCount = 0;
        state.verificationPassCount = 0;
        state.totalNoWriteTokens = 0;
        state.recentAssistantTexts = [];
        state.recentToolSignatures = [];
        state.pendingTools = [];
        state.durationPenaltyApplied = false;
        return {
            action: 'stay',
            fromTier: prevTier,
            toTier: 'L1',
            score: 0,
            reasons: ['user_turn_reset'],
            snapshot: toSnapshot(state),
        };
    }
    /** Buffers a tool result belonging to the active step before `onStepEnd` runs. */
    onToolResult(sessionId, tool, nowMs = Date.now()) {
        const state = this.getOrCreateSession(sessionId, nowMs);
        state.pendingTools.push(tool);
    }
    /**
     * Evaluates all 5 objective anti-thrash signals + positive decay + hysteresis lock
     * at the end of a top-level agent step.
     */
    onStepEnd(sessionId, event) {
        const nowMs = event.nowMs ?? Date.now();
        const state = this.getOrCreateSession(sessionId, nowMs);
        const cfg = this.config;
        const fromTier = state.currentTier;
        const reasons = [];
        const stepTools = [...state.pendingTools, ...(event.tools ?? [])];
        state.pendingTools = [];
        const topLevelTools = stepTools.filter((t) => t.isTopLevel);
        const subCallsInStep = stepTools.length - topLevelTools.length;
        state.subCallCount += subCallsInStep;
        state.topLevelSteps += 1;
        state.lastStepAtMs = nowMs;
        const effectiveWriteInStep = topLevelTools.some((t) => isEffectiveWriteTool(t, cfg));
        const verificationPassInStep = topLevelTools.some((t) => isVerificationPassTool(t, cfg));
        // Signal 1: Sliding-window (recent N steps) 2-gram Jaccard semantic repetition
        const normalizedText = normalizeTextForBigrams(event.assistantText);
        if (normalizedText.length >= cfg.minTextLengthForJaccard) {
            let maxJaccard = 0;
            for (const prevText of state.recentAssistantTexts) {
                const sim = computeBigramJaccard(event.assistantText, prevText);
                if (sim > maxJaccard)
                    maxJaccard = sim;
            }
            if (maxJaccard >= cfg.jaccardThreshold) {
                state.thrashScore += cfg.weightSemanticRepetition;
                reasons.push(`semantic_repetition(jaccard=${maxJaccard.toFixed(2)}>=${cfg.jaccardThreshold},+${cfg.weightSemanticRepetition})`);
            }
            state.recentAssistantTexts.push(event.assistantText);
            if (state.recentAssistantTexts.length > cfg.jaccardWindowSize) {
                state.recentAssistantTexts.shift();
            }
        }
        // Signal 2: Read-only micro-step spin (only when no effective write occurred in this step)
        if (!effectiveWriteInStep) {
            state.consecutiveReadOnlySteps += 1;
            if (state.consecutiveReadOnlySteps >= cfg.readOnlyStreakThreshold) {
                state.thrashScore += cfg.weightReadOnlySpin;
                reasons.push(`read_only_spin(streak=${state.consecutiveReadOnlySteps}>=${cfg.readOnlyStreakThreshold},+${cfg.weightReadOnlySpin})`);
            }
            if (topLevelTools.length === 1 &&
                state.consecutiveReadOnlySteps >= 2 &&
                !verificationPassInStep) {
                state.thrashScore += cfg.weightSingleToolMicroStep;
                reasons.push(`single_tool_micro_step(+${cfg.weightSingleToolMicroStep})`);
            }
        }
        // Signal 3: Consecutive tool errors & duplicate tool/args signature
        const stepHasTopLevelError = topLevelTools.some((t) => t.isError);
        if (stepHasTopLevelError) {
            state.consecutiveToolErrorSteps += 1;
            if (state.consecutiveToolErrorSteps >= cfg.toolErrorStreakThreshold) {
                state.thrashScore += cfg.weightConsecutiveToolErrors;
                reasons.push(`consecutive_tool_errors(streak=${state.consecutiveToolErrorSteps}>=${cfg.toolErrorStreakThreshold},+${cfg.weightConsecutiveToolErrors})`);
            }
        }
        else if (topLevelTools.length > 0) {
            state.consecutiveToolErrorSteps = 0;
        }
        let duplicateAddedInStep = false;
        for (const tool of topLevelTools) {
            const sig = buildToolSignature(tool);
            if (!duplicateAddedInStep && state.recentToolSignatures.includes(sig)) {
                state.thrashScore += cfg.weightDuplicateToolCall;
                reasons.push(`duplicate_tool_signature(${tool.toolName},+${cfg.weightDuplicateToolCall})`);
                duplicateAddedInStep = true;
            }
            state.recentToolSignatures.push(sig);
            if (state.recentToolSignatures.length > cfg.toolSignatureWindowSize) {
                state.recentToolSignatures.shift();
            }
        }
        // Signal 4: Turn duration, no-write step cap, and no-write token bloat
        const elapsedMs = Math.max(0, nowMs - state.turnStartedAtMs);
        if (!effectiveWriteInStep && state.effectiveWriteCount === 0) {
            const stepTokens = computeNonCacheReadTokens(event.usage);
            state.totalNoWriteTokens += stepTokens;
            if (elapsedMs > cfg.maxTurnDurationMs && !state.durationPenaltyApplied) {
                state.thrashScore += cfg.weightTurnDurationExceeded;
                state.durationPenaltyApplied = true;
                reasons.push(`turn_duration_exceeded(${elapsedMs}ms>${cfg.maxTurnDurationMs}ms,+${cfg.weightTurnDurationExceeded})`);
            }
            if (state.topLevelSteps >= cfg.maxStepsWithoutWrite) {
                state.thrashScore += cfg.weightStepCapExceeded;
                reasons.push(`steps_without_write_cap(${state.topLevelSteps}>=${cfg.maxStepsWithoutWrite},+${cfg.weightStepCapExceeded})`);
            }
            if (state.totalNoWriteTokens > cfg.maxNoWriteTokens) {
                state.thrashScore += cfg.weightTokenBloat;
                reasons.push(`no_write_token_bloat(${state.totalNoWriteTokens}>${cfg.maxNoWriteTokens},+${cfg.weightTokenBloat})`);
            }
        }
        // Signal 5: Positive decay on effective write and verification pass
        if (effectiveWriteInStep) {
            state.effectiveWriteCount += 1;
            state.consecutiveReadOnlySteps = 0;
            state.totalNoWriteTokens = 0;
            state.thrashScore = Math.max(0, state.thrashScore - cfg.decayOnEffectiveWrite);
            reasons.push(`effective_write_decay(-${cfg.decayOnEffectiveWrite})`);
        }
        if (verificationPassInStep) {
            state.verificationPassCount += 1;
            state.thrashScore = Math.max(0, state.thrashScore - cfg.decayOnVerificationPass);
            reasons.push(`verification_pass_decay(-${cfg.decayOnVerificationPass})`);
        }
        state.thrashScore = Math.max(0, state.thrashScore);
        // Tier escalation with hysteresis lock (never downgrades until real user message)
        let targetTier = state.currentTier;
        if (state.currentTier === 'L1') {
            if (cfg.enableL3 && state.thrashScore >= cfg.escalateToL3Score) {
                targetTier = 'L3';
            }
            else if (state.thrashScore >= cfg.escalateToL2Score) {
                targetTier = 'L2';
            }
        }
        else if (state.currentTier === 'L2') {
            if (cfg.enableL3 && state.thrashScore >= cfg.escalateToL3Score) {
                targetTier = 'L3';
            }
        }
        const reportedScore = state.thrashScore;
        const escalated = targetTier !== fromTier;
        if (escalated) {
            state.currentTier = targetTier;
            state.hysteresisLocked = true;
            reasons.push(`escalated:${fromTier}->${targetTier}`);
            if (fromTier === 'L1' && targetTier === 'L2') {
                // Reset L2 baseline so normal L2 context reads do not immediately bounce to L3
                state.thrashScore = 0;
                state.consecutiveReadOnlySteps = 0;
                state.totalNoWriteTokens = 0;
                state.durationPenaltyApplied = false;
            }
        }
        return {
            action: escalated ? 'escalate' : 'stay',
            fromTier,
            toTier: state.currentTier,
            score: reportedScore,
            reasons,
            snapshot: toSnapshot(state),
        };
    }
}
//# sourceMappingURL=detector.js.map