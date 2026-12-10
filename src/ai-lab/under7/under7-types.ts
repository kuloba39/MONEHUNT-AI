import type { Under7PersistenceDiagnostics } from './under7-persistence-types';

export const UNDER7_BARRIER = 7;

/*
 * Legacy evaluator constants. The active shadow observer does not consult
 * these values, and they are not approved strategy thresholds. In
 * particular, UNDER7_COOLDOWN_TICKS is not an authorized per-market
 * cooldown. Do not wire the legacy evaluator into the active path.
 */
// Legacy 100-tick evaluator window. The unwired engine still uses it.
export const UNDER7_WINDOW_SIZE = 100;

export const UNDER7_MIN_SUCCESS_COUNT = 72;

export const UNDER7_MAX_PRESSURE_DECAY = 0.3;

export const UNDER7_MAX_CLUSTERING = 0.1;

export const UNDER7_MAX_HIGH_MOMENTUM = 0.05;

export const UNDER7_MIN_SCORE = 75;

export const UNDER7_REQUIRED_CONFIRMATIONS = 3;

export const UNDER7_COOLDOWN_TICKS = 3;

export type Under7SignalStatus = 'WAIT' | 'READY';

export type Under7SignalReason =
    | 'UNSUPPORTED'
    | 'CONTRACT_SUPPORT_UNKNOWN'
    | 'MARKET_CLOSED'
    | 'MARKET_SUSPENDED'
    | 'PIP_SIZE_UNKNOWN'
    | 'INSUFFICIENT_TICKS'
    | 'STALE_TICKS'
    | 'TICK_CONFLICT'
    | 'FEED_ERROR'
    | 'SUCCESS_SHARE_LOW'
    | 'HIGH_PRESSURE'
    | 'HIGH_CLUSTER'
    | 'MOMENTUM_RISING'
    | 'SCORE_LOW'
    | 'CONFIRMATION_PENDING'
    | 'COOLDOWN'
    | 'ACTIVE_SIGNAL_EXISTS'
    | 'SIGNAL_EXPIRED';

export type Under7DigitClass =
    | 'SUCCESS'
    | 'HIGH_PRESSURE'
    | 'UNKNOWN';

export interface Under7Metrics {
    tickCount: number;
    successCount: number;
    highCount: number;
    successShare: number;
    highShare: number;
    pressureDecay: number;
    clustering: number;
    recentHighShare: number;
    previousHighShare: number;
    highMomentum: number;
    digitMomentum: number;
    frequencyScore: number;
    pressureScore: number;
    momentumScore: number;
    score: number;
}

export interface Under7GateResults {
    successCount: boolean;
    pressure: boolean;
    clustering: boolean;
    momentum: boolean;
    score: boolean;
    confirmation: boolean;
    cooldown: boolean;
    noActiveSignal: boolean;
    all: boolean;
}

export interface Under7EvaluationInput {
    digits: readonly number[];
    confirmationCount?: number;
    cooldownTicks?: number;
    hasActiveSignal?: boolean;
}

export interface Under7Evaluation {
    status: Under7SignalStatus;
    reason: Under7SignalReason | null;
    metrics: Under7Metrics;
    gates: Under7GateResults;
    confirmationCount: number;
    cooldownTicks: number;
}

/*
 * ------------------------------------------------------------------
 * SHADOW MODE
 * ------------------------------------------------------------------
 *
 * The types below describe observation-only infrastructure. They must
 * never be used to buy, sell, propose, dispatch, reserve a signal or
 * start a bot. Strategy thresholds, ranking and qualification remain
 * unapproved and are represented as explicit unknowns.
 */

export const UNDER7_DEFAULT_MARKET = '1HZ75V';

/*
 * Evidence-collection horizon, not an approved statistical sample-size or
 * power requirement. Strategy-owner approval is still required before any
 * statistical interpretation.
 */
export const UNDER7_QUALIFICATION_TICKS = 1000;

/* Rolling observation window: 500 ticks. */
export const UNDER7_SECONDARY_OBSERVATION_WINDOW = 500;

// Separate 100-tick rolling observation window; not trigger qualification.
export const UNDER7_OBSERVATION_WINDOW = 100;

export const UNDER7_DIAGNOSTIC_WINDOW = 200;

export const UNDER7_TRIGGER_RUN = 3;

/*
 * Trigger evidence requires 1,000 preceding qualification ticks
 * plus the three trigger ticks.
 */
export const UNDER7_MIN_ACCEPTED_TICKS =
    UNDER7_QUALIFICATION_TICKS + UNDER7_TRIGGER_RUN;

/*
 * Observation-only resource bounds. Buffered ticks are counted so a
 * delayed pip size can never silently discard live evidence.
 */
export const UNDER7_MAX_BUFFERED_TICKS = 2048;

export const UNDER7_MAX_PENDING_HISTORY_TICKS = 512;

export const UNDER7_MAX_PIP_SIZE = 20;

export type Under7ShadowStatus =
    | 'WAIT'
    | 'TRIGGERED'
    | 'TRIGGER_OBSERVED_UNVALIDATED'
    | 'UNAVAILABLE'
    | 'INSUFFICIENT_EVIDENCE';

export type Under7TickRejectionReason =
    | 'MARKET_MISMATCH'
    | 'UNSUPPORTED_MARKET'
    | 'INVALID_EPOCH'
    | 'INVALID_QUOTE'
    | 'PIP_SIZE_UNKNOWN'
    | 'PIP_SIZE_CONFLICT'
    | 'INVALID_DIGIT'
    | 'DUPLICATE'
    | 'OUT_OF_ORDER'
    | 'TICK_CONFLICT'
    | 'GENERATION_INVALIDATION_PENDING';

export interface Under7RawTick {
    market: string;
    quote: string;
    epoch: number;
    pipSize: number | null | undefined;
    /*
     * Optional authoritative sequence id. When present and contiguous it
     * can verify continuity; when absent continuity stays UNKNOWN.
     */
    sequenceId?: string | number | null;
}

export type Under7TickEvidenceIntegrity =
    | 'LIVE_ORDERED'
    | 'HISTORY_ORDERED'
    | 'OUT_OF_ORDER'
    | 'UNKNOWN';

/*
 * Continuity is a derived observation over accepted epoch spacing. It is
 * never used to sort, repair or fabricate ticks, and it is not sufficient
 * on its own to verify that the sequence is complete.
 */
export type Under7TickContinuity =
    | 'CONTINUOUS'
    | 'DISCONTINUOUS'
    | 'UNKNOWN';

/*
 * Verified continuity requires authoritative sequence evidence (for
 * example a contiguous monotonic sequence id supplied by the feed). Regular
 * epoch spacing alone must never be reported as verified.
 */
export type Under7ContinuityEvidence =
    | 'VERIFIED_CONTINUOUS'
    | 'VERIFIED_DISCONTINUOUS'
    | 'UNKNOWN';

export type Under7EligibilityStatus = 'ELIGIBLE' | 'INELIGIBLE';

export interface Under7AcceptedTick {
    market: string;
    quote: string;
    epoch: number;
    pipSize: number;
    digit: number;
    sequence: number;
    evidenceIntegrity: Under7TickEvidenceIntegrity;
    sequenceId: string | number | null;
    /*
     * Eligibility is frozen per accepted tick. A later metadata change
     * cannot retroactively make earlier evidence eligible.
     */
    eligibilityVerified: boolean;
}

export interface Under7RejectedTick {
    market: string;
    quote: string;
    epoch: number;
    reason: Under7TickRejectionReason;
}

export interface Under7WindowSnapshot {
    size: number;
    available: boolean;
    tickCount: number;
    successCount: number | null;
    highCount: number | null;
    successShare: number | null;
    highShare: number | null;
}

/*
 * Strategy policy: every overlapping canonical window is recorded. Nothing
 * is suppressed or folded together by the observation layer.
 */
export type Under7TriggerOverlapPolicy = 'RECORD_ALL';

/*
 * Canonical identity is marketSymbol plus the three ordered epochs. No
 * provisional or display-derived identity is accepted.
 */
export type Under7TriggerIdentityStatus = 'CANONICAL';

export type Under7HistoryOrdering =
    | 'VALID'
    | 'OUT_OF_ORDER'
    | 'UNKNOWN';

export interface Under7Trigger {
    id: string;
    market: string;
    digits: [number, number, number];
    epochs: [number, number, number];
    detectedAtEpoch: number;
    qualificationDigits: number[] | null;
    qualificationComplete: boolean;
    runLength: number;
    /** True when this trigger arrived during its market's cooldown. */
    occurredDuringCooldown: boolean;
    evidenceIntegrity: Under7TickEvidenceIntegrity;
    /*
     * Only authoritative sequence evidence can verify continuity. The
     * epoch-spacing heuristic is retained separately for diagnostics.
     */
    evidenceContinuity: Under7ContinuityEvidence;
    continuityHeuristic: Under7TickContinuity;
    /*
     * Eligibility is a hard gate: an unknown or ineligible market can
     * never produce qualification evidence.
     */
    eligibilityVerified: boolean;
    /*
     * Frozen at trigger time. A later valid batch never rewrites the
     * integrity of an earlier trigger.
     */
    evidenceValid: boolean;
    overlapPolicy: Under7TriggerOverlapPolicy;
    identityStatus: Under7TriggerIdentityStatus;
}

export type Under7TriggerRecordStatus =
    | 'CURRENT'
    | 'STALE'
    | 'UNKNOWN';

export type Under7MarketFreshness =
    | 'FRESH'
    | 'STALE'
    | 'RECOVERING';

export type Under7MarketFreshnessReason =
    | 'INITIAL_EVIDENCE'
    | 'FEED_OUTAGE'
    | 'HISTORY_TIMEOUT'
    | 'HISTORY_FAILED'
    | 'API_DETACHED'
    | 'API_GENERATION_RESET'
    | 'RECONNECTED'
    | 'SUBSCRIPTION_REPLACED'
    | 'INVALID_FRESHNESS_CONFIGURATION'
    | 'RECOVERY_WINDOW_COMPLETE';

export type Under7TriggerRecordPersistence =
    | 'PERSISTED'
    | 'MEMORY_ONLY'
    | 'UNAVAILABLE'
    | 'STORAGE_EXHAUSTED';

/*
 * Append outcomes describe what happened to one canonical trigger window.
 * A duplicate is the same canonical evidence; a revision is the same
 * canonical window whose frozen evidence changed.
 */
export type Under7TriggerAppendOutcome =
    | 'APPENDED'
    | 'CONFLICT'
    | 'DUPLICATE'
    | 'STORAGE_EXHAUSTED'
    | 'STORAGE_UNAVAILABLE';

export interface Under7TriggerAppendResult {
    outcome: Under7TriggerAppendOutcome;
    record: Under7TriggerRecord;
    persisted: boolean;
    error: string | null;
}

export interface Under7TriggerRecord {
    id: string;
    schemaVersion: 1;
    triggerId: string;
    market: string;
    digits: [number, number, number];
    epochs: [number, number, number];
    detectedAtEpoch: number;
    detectedAt: string;
    runLength: number;
    occurredDuringCooldown: boolean;
    qualificationComplete: boolean;
    evidenceIntegrity: Under7TickEvidenceIntegrity;
    continuityEvidence: Under7ContinuityEvidence;
    continuityHeuristic: Under7TickContinuity;
    eligibility: {
        status: Under7EligibilityStatus;
        exchangeOpen: boolean | null;
        tradingSuspended: boolean | null;
        contractSupported: boolean | null;
    };
    evidenceValid: boolean;
    status: Under7TriggerRecordStatus;
    identityStatus: Under7TriggerIdentityStatus;
    overlapPolicy: Under7TriggerOverlapPolicy;
    revision: number;
    previousStatus: Under7TriggerRecordStatus | null;
    persistence: Under7TriggerRecordPersistence;
    storeError: string | null;
    unknowns: string[];
}

export interface Under7TriggerRecordSummary {
    count: number;
    current: number;
    stale: number;
    unknown: number;
    duplicates: number;
    conflicts: number;
    revisions: number;
    storageExhausted: number;
    lastPersistence: Under7TriggerRecordPersistence;
    lastPersistenceError: string | null;
    storageKey: string;
}

export interface Under7MarketMetadata {
    symbol: string;
    name: string | null;
    market: string | null;
    pipSize: number | null;
    exchangeOpen: boolean | null;
    tradingSuspended: boolean | null;
    contractSupported: boolean | null;
}

export interface Under7ShadowDiagnostics {
    shadowOnly: true;
    executable: false;
    brokerActions: 'NONE';
    thresholdsApproved: false;
    pipSizeSource: 'FEED' | 'METADATA' | 'UNKNOWN';
    historyOrdering: Under7HistoryOrdering;
    acceptedTicks: number;
    rejectedTicks: number;
    suppressedTriggerCount: number;
    lastRejection: Under7RejectedTick | null;
    windows: {
        main: Under7WindowSnapshot;
        secondary: Under7WindowSnapshot;
        observation: Under7WindowSnapshot;
        diagnostic: Under7WindowSnapshot;
    };
    unavailableRules: Array<'W2' | 'W3'>;
    pendingDecisions: string[];
    notes: string[];
    triggerRecords: Under7TriggerRecordSummary;
}

export interface Under7ShadowMarketState {
    market: Under7MarketMetadata;
    /*
     * Feed metadata generation that produced this market state. Evidence
     * from an older generation must be re-verified before reuse.
     */
    metadataGeneration: number;
    freshness: Under7MarketFreshness;
    freshnessReason: Under7MarketFreshnessReason;
    status: Under7ShadowStatus;
    blockingReasons: string[];
    acceptedTicks: number;
    rejectedTicks: number;
    lastAcceptedEpoch: number | null;
    cooldownTicksRemaining: number;
    lastTrigger: Under7Trigger | null;
    triggerCount: number;
    triggeredAtLatestTick: boolean;
    evidenceValidTriggerAtLatestTick: boolean;
    diagnostics: Under7ShadowDiagnostics;
}

export interface Under7ShadowScannerState {
    focusMarket: string;
    /*
     * Monotonic scanner generation. A feed metadata generation change
     * invalidates retained evidence and forces re-verification.
     */
    generation: number;
    markets: Under7ShadowMarketState[];
    focus: Under7ShadowMarketState | null;
}

export type Under7FeedDropReason =
    | 'INVALID_TICK'
    | 'DUPLICATE_DELIVERY'
    | 'DEFERRED_QUEUE_OVERFLOW'
    | 'PENDING_HISTORY_OVERFLOW'
    | 'HISTORY_TIMEOUT'
    | 'HISTORY_FAILED'
    | 'SUPERSEDED_HISTORY'
    | 'API_DETACHED';

export type Under7FeedIgnoreReason =
    | 'NO_SUBSCRIPTION'
    | 'FOREIGN_SUBSCRIPTION';

export interface Under7FeedDiagnostics {
    started: boolean;
    metadataGeneration: number;
    received: number;
    accepted: number;
    rejected: number;
    ignored: number;
    dropped: number;
    deferred: number;
    buffered: number;
    dropReasons: Partial<
        Record<Under7FeedDropReason, number>
    >;
    ignoreReasons: Partial<
        Record<Under7FeedIgnoreReason, number>
    >;
    metadataAvailable: number;
    metadataMissing: number;
    metadataMissingMarkets: string[];
    metadataPending: number;
    eligibilityAvailable: number;
    dedupeKeys: number;
    dedupeOverflow: boolean;
    invalidFreshnessTimeoutMarkets: string[];
    /*
     * D10 adapter state is separate from the synchronous legacy mirror
     * summary above. It reports what happened to evidence persistence,
     * including pending work and failures, without treating queued work as
     * durable.
     */
    persistence: Under7PersistenceDiagnostics;
}



export const UNDER7_SUPPORTED_MARKETS = [
    '1HZ10V',
    '1HZ15V',
    '1HZ25V',
    '1HZ30V',
    '1HZ50V',
    '1HZ75V',
    '1HZ90V',
    '1HZ100V',
    'R_10',
    'R_25',
    'R_50',
    'R_75',
    'R_100',
] as const;
