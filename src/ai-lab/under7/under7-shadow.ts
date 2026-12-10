import {
    Under7HistoryOrdering,
    Under7RejectedTick,
    Under7ShadowDiagnostics,
    Under7TriggerRecordSummary,
    Under7WindowSnapshot,
} from './under7-types';

/*
 * Every entry below is a decision or piece of evidence that the spec has not
 * resolved. Shadow mode must keep surfacing them rather than inventing an
 * answer that could later be mistaken for an approved strategy rule.
 */
export const UNDER7_PENDING_DECISIONS: readonly string[] = [
    'OWNER DECISION: W2 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
    'OWNER DECISION: W3 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
    'NF39/F9: Under7 signal expiry and liveness rules are unresolved.',
    'W4 measurement methodology is approved in principle only; passive observation and data collection require separate authorization, no timeout is approved, and every market remains stale until representative per-market evidence and an individual timeout approval exist.',
    'D3 server-side trusted-identity and independent dual-authorization architecture is approved in principle only; no identity provider or external service is authorized, and correction writing remains blocked.',
    'D6 separate contract-performance and trigger-frequency evaluation tracks plus a versioned preregistered methodology with historical-development, untouched out-of-sample, and prospective stages are approved; alpha, power, effect size, sample size, multiplicity, and profitability or significance claims remain unapproved, and forward observation requires separate authorization.',
    'Statistical thresholds, score weights and ranking are not approved.',
    'Whether an authoritative feed supplies market open state, suspension and contract support for every market remains unverified.',
    'Runtime and broker evidence, plus the original pre-v1.15 baseline, are not recovered.',
    'Trigger-to-signal lifecycle is observation-only; execution semantics remain intentionally disabled.',
    'The RECORD_ALL overlap policy is applied; whether downstream ranking should deduplicate overlapping windows remains unresolved.',
    'Canonical identity uses market symbol plus the three ordered epochs; whether that identity is unique across reconnects remains unverified.',
    'Historical source ordering is validated per market; the supplied order is never silently sorted.',
    'OWNER DECISION: D8 tick continuity remains UNKNOWN; epochs, arrival order, local tick or subscription IDs, deduplication keys, and generic extension fields cannot establish continuity. Reconsider only with authoritative provider documentation or written confirmation of sequence ordering, scope, duplicate, gap, reset, and reconnection semantics.',
    'OWNER DECISION: D10 clustering remains disabled and must not be wired into the active path. Any proposal requires a defined algorithm/features, validation, ownership, lifetime/versioning, cluster identity, stability and acceptance criteria, and independent out-of-sample and prospective validation.',
    'Trigger records are append-only in memory; local storage is best-effort, and quota or unavailable storage is reported rather than assumed durable.',
];

export const UNDER7_UNAVAILABLE_RULES = ['W2', 'W3'] as const;

export interface Under7ShadowDiagnosticsInput {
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
    notes?: readonly string[];
    triggerRecords?: Under7TriggerRecordSummary;
}

export function buildUnder7ShadowDiagnostics(
    input: Under7ShadowDiagnosticsInput,
): Under7ShadowDiagnostics {
    return {
        shadowOnly: true,
        executable: false,
        brokerActions: 'NONE',
        thresholdsApproved: false,
        pipSizeSource: input.pipSizeSource,
        historyOrdering: input.historyOrdering,
        acceptedTicks: input.acceptedTicks,
        rejectedTicks: input.rejectedTicks,
        suppressedTriggerCount:
            input.suppressedTriggerCount,
        lastRejection: input.lastRejection,
        windows: input.windows,
        unavailableRules: [...UNDER7_UNAVAILABLE_RULES],
        pendingDecisions: [...UNDER7_PENDING_DECISIONS],
        notes: [...(input.notes ?? [])],
        triggerRecords:
            input.triggerRecords ?? {
                count: 0,
                current: 0,
                stale: 0,
                unknown: 0,
                duplicates: 0,
                conflicts: 0,
                revisions: 0,
                storageExhausted: 0,
                lastPersistence: 'UNAVAILABLE',
                lastPersistenceError: null,
                storageKey: '',
            },
    };
}

export function createUnder7HistoryOrderingNote(
    ordering: Under7HistoryOrdering,
): string | null {
    if (ordering === 'OUT_OF_ORDER') {
        return 'Historical source ordering was out of order; supplied order was preserved and never sorted.';
    }

    if (ordering === 'UNKNOWN') {
        return 'Historical source ordering has not been validated.';
    }

    return null;
}

export function createUnder7ShadowNotes(
    pendingEvidence: readonly string[],
): string[] {
    const notes = [
        'Shadow mode only: this module never places orders, reserves signals or starts a bot.',
    ];

    for (const evidence of pendingEvidence) {
        notes.push(`Pending evidence: ${evidence}.`);
    }

    return notes;
}
