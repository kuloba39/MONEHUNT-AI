import type { Under7Trigger } from './under7-types';

/*
 * Public lifecycle data contracts only. The mutating lifecycle implementation
 * is scanner-private; exporting a lifecycle object here would let callers
 * manufacture batches or freshness decisions outside the scanner boundary.
 */

export const UNDER7_AUTHORIZED_SLOTS = [1, 2, 3] as const;

export const UNDER7_LIFECYCLE_EVENT_LIMIT = 100_000;

export type Under7ObservationSlot =
    (typeof UNDER7_AUTHORIZED_SLOTS)[number];

export interface Under7ObservedSignal {
    readonly triggerId: string;
    readonly authorizedSlots: readonly Under7ObservationSlot[];
    readonly observedSlots: readonly Under7ObservationSlot[];
}

export interface Under7ObservationBatch {
    readonly batchId: string;
    readonly generation: number;
    readonly generationId: string;
    readonly market: string;
    readonly position: number;
    readonly executable: false;
    readonly eligible: boolean;
    readonly signal: Under7ObservedSignal | null;
    readonly replacement: Under7ObservedSignal | null;
    readonly replacementEligible: boolean;
}

export type Under7LifecycleEventKind =
    | 'BATCH_CREATED'
    | 'SIGNAL_ASSOCIATED'
    | 'SLOT_OBSERVED'
    | 'EVIDENCE_VALIDATED'
    | 'ELIGIBILITY_GRANTED'
    | 'ELIGIBILITY_REJECTED'
    | 'ELIGIBILITY_REVOKED'
    | 'REPLACEMENT_REGISTERED'
    | 'REPLACEMENT_ACTIVATED'
    | 'GENERATION_INVALIDATED';

export interface Under7LifecycleEventInput {
    readonly eventId: string;
    readonly generation: number;
    readonly generationId: string;
    readonly batchId: string | null;
    readonly relatedBatchId: string | null;
    readonly market: string | null;
    readonly triggerId: string | null;
    readonly kind: Under7LifecycleEventKind;
    readonly reason: string | null;
    readonly occurredAt: string;
    readonly triggerEvidence: Under7Trigger | null;
    readonly triggerRecordPersistence?:
        | 'PERSISTED'
        | 'FAILED'
        | 'UNAVAILABLE'
        | 'UNTRUSTED';
    readonly affectedBatchIds?: readonly string[];
    readonly affectedTriggerIds?: readonly string[];
}

export interface Under7LifecycleEvent extends Under7LifecycleEventInput {
    readonly sequence: number;
}

export interface Under7LifecycleHistoryEntry
    extends Under7LifecycleEventInput {
    readonly sequence: number | null;
    readonly persistence: 'PERSISTED' | 'PENDING' | 'FAILED';
}

export interface Under7LifecycleAuditAppendResult {
    readonly persisted: boolean;
    readonly sequence: number | null;
    readonly error: string | null;
}

export interface Under7LifecycleAuditStore {
    appendLifecycleEvent(
        event: Under7LifecycleEventInput,
    ): Promise<Under7LifecycleAuditAppendResult>;
    getLifecycleEvents(): Promise<readonly Under7LifecycleEvent[]>;
}

export interface Under7LifecycleAuditDiagnostics {
    readonly status: 'DURABLE' | 'PENDING' | 'DEGRADED' | 'UNAVAILABLE';
    readonly pending: number;
    readonly persisted: number;
    readonly failed: number;
    readonly lastError: string | null;
}

export interface Under7LifecycleResetResult {
    readonly durable: boolean;
    readonly generation: number;
    readonly error: string | null;
}
