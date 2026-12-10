import {
    Under7ContinuityEvidence,
    Under7EligibilityStatus,
    Under7MarketMetadata,
    Under7TickContinuity,
    Under7TickEvidenceIntegrity,
    Under7Trigger,
    Under7TriggerIdentityStatus,
    Under7TriggerOverlapPolicy,
    Under7TriggerRecordStatus,
} from './under7-types';

export const UNDER7_EVIDENCE_DB_NAME =
    'monehunt-under7-evidence';

export const UNDER7_EVIDENCE_DB_VERSION = 2;

export const UNDER7_OBSERVATION_SEQ_CAP = 1_000_000;

export const UNDER7_CHAIN_SCAN_LIMIT = 1_000_000;

/* The log refuses new events at capacity; it never evicts historical rows. */

export type Under7ObservationReviewState =
    | 'BASELINE'
    | 'CONFLICT'
    | 'MIGRATED_HEAD'
    | 'CORRECTION_SOURCE';

export type Under7RevisionKind =
    | 'BASELINE'
    | 'MIGRATED_SINGLE_HEAD'
    | 'MIGRATED_TRUNCATED_HEAD'
    | 'CORRECTION';

export type Under7ChainState =
    | 'VERIFIED'
    | 'MIGRATED_SINGLE_HEAD'
    | 'MIGRATED_TRUNCATED_HEAD'
    | 'BROKEN'
    | 'ORPHAN_CLAIM';

export type Under7IntegrityFailureCode =
    | 'ORPHAN_RECORD'
    | 'ORPHAN_OBSERVATION'
    | 'ORPHAN_REVISION'
    | 'ORPHAN_CLAIM'
    | 'SEQUENCE_CORRUPT'
    | 'SEQUENCE_SCAN_LIMIT'
    | 'SEQUENCE_EXHAUSTED'
    | 'BROKEN_CHAIN_MISSING_OBSERVATION'
    | 'MIGRATION_ORPHAN_RECORD'
    | 'MIGRATION_INCOMPLETE'
    | 'MIGRATION_INVALID_HEAD';

export interface Under7ClaimRow {
    triggerId: string;
    market: string;
    createdAt: string;
    originRevision: number;
    originObservationSeq: number;
}

export interface Under7ObservationRow {
    triggerId: string;
    observationSeq: number;
    observationSignature: string;
    reviewState: Under7ObservationReviewState;
    observedAt: string;
    chainStateAtWrite: Under7ChainState;
    trigger: Under7Trigger;
    metadata: Under7MarketMetadata;
    status: Under7TriggerRecordStatus;
    persistence: 'PERSISTED';
}

export interface Under7RevisionRow {
    triggerId: string;
    revision: number;
    kind: Under7RevisionKind;
    originOf?: string;
    previousRevision: number | null;
    previousStatus: Under7TriggerRecordStatus | null;
    observationSeq: number;
    status: Under7TriggerRecordStatus;
    statusSource: 'DERIVED' | 'LEGACY';
    authorization: null;
    unretainedRevisionSpan: number;
    createdAt: string;
}

export interface Under7MetaRow {
    key: string;
    value: string;
}

export type Under7ObserveStatus =
    | 'BASELINE'
    | 'DUPLICATE'
    | 'CONFLICT'
    | 'FAILED_CLOSED'
    | 'STORAGE_UNAVAILABLE';

export interface Under7ObserveResult {
    status: Under7ObserveStatus;
    triggerId: string;
    observationSignature: string;
    observationSeq: number | null;
    revision: number | null;
    chainState: Under7ChainState | null;
    persisted: boolean;
    markerStatus:
        | 'CLEARED'
        | 'REJECTED'
        | 'PERSISTED_MARKER_STALE'
        | 'JOURNAL_UNAVAILABLE'
        | 'NONE';
    integrityFailure: Under7IntegrityFailureCode | null;
    message: string | null;
}

export interface Under7EvidenceSummary {
    claims: number;
    observations: number;
    revisions: number;
    baselines: number;
    conflicts: number;
    migratedHeads: number;
    corrections: number;
    brokenChains: number;
}

export interface Under7TriggerEvidence {
    claim: Under7ClaimRow | null;
    observations: Under7ObservationRow[];
    revisions: Under7RevisionRow[];
    chainState: Under7ChainState | null;
    integrityFailure: Under7IntegrityFailureCode | null;
}

export interface Under7MigrationResult {
    imported: number;
    duplicates: number;
    conflicts: number;
    orphans: number;
    failed: number;
    results: Array<{
        triggerId: string;
        status:
            | 'IMPORTED'
            | 'DUPLICATE'
            | 'CONFLICT'
            | 'ORPHAN'
            | 'FAILED';
        message: string | null;
    }>;
}

export type Under7PersistenceInitializationStatus =
    | 'IDLE'
    | 'INITIALIZING'
    | 'READY'
    | 'FAILED'
    | 'CLOSING'
    | 'CLOSED';

export type Under7PersistenceFlushStatus =
    | 'DURABLE'
    | 'DEGRADED'
    | 'FAILED'
    | 'CLOSED';

export interface Under7PersistenceFlushResult {
    status: Under7PersistenceFlushStatus;
    pending: number;
    persisted: number;
    duplicates: number;
    conflicts: number;
    failed: number;
    error: string | null;
}

export interface Under7PersistenceCloseOptions {
    drainTimeoutMs?: number;
}

export type Under7PersistenceCloseStatus =
    | 'DRAINED'
    | 'TIMEOUT'
    | 'FAILED'
    | 'ALREADY_CLOSED';

export interface Under7PersistenceCloseResult {
    status: Under7PersistenceCloseStatus;
    pending: number;
    error: string | null;
}

/*
 * A snapshot of D10 adapter state. Counter values describe operations
 * attempted through this adapter instance; they are not a replacement for
 * Under7EvidenceSummary totals read from the database.
 */
export interface Under7PersistenceDiagnostics {
    initialization: Under7PersistenceInitializationStatus;
    initializationError: string | null;
    closed: boolean;
    enqueued: number;
    pending: number;
    persisted: number;
    duplicates: number;
    conflicts: number;
    failed: number;
    lastObserve: Under7ObserveResult | null;
    lastError: string | null;
    migration: Under7MigrationResult | null;
    migrationError: string | null;
}

export interface Under7PersistenceRuntime {
    getPersistenceDiagnostics(): Under7PersistenceDiagnostics;
    subscribePersistenceDiagnostics(
        listener: (diagnostics: Under7PersistenceDiagnostics) => void,
    ): () => void;
    flush(): Promise<Under7PersistenceFlushResult>;
    close(
        options?: Under7PersistenceCloseOptions,
    ): Promise<Under7PersistenceCloseResult>;
}

const tickEvidenceIntegrity = (
    value: Under7TickEvidenceIntegrity,
): Under7TickEvidenceIntegrity => value;

const continuityEvidence = (
    value: Under7ContinuityEvidence,
): Under7ContinuityEvidence => value;

const continuityHeuristic = (
    value: Under7TickContinuity,
): Under7TickContinuity => value;

const identityStatus = (
    value: Under7TriggerIdentityStatus,
): Under7TriggerIdentityStatus => value;

const overlapPolicy = (
    value: Under7TriggerOverlapPolicy,
): Under7TriggerOverlapPolicy => value;

const eligibilityStatus = (
    value: Under7EligibilityStatus,
): Under7EligibilityStatus => value;

export const createUnder7ObservationSignature = (
    trigger: Under7Trigger,
    metadata: Under7MarketMetadata,
): string =>
    JSON.stringify({
        market: trigger.market,
        digits: trigger.digits,
        epochs: trigger.epochs,
        detectedAtEpoch: trigger.detectedAtEpoch,
        qualificationDigits: trigger.qualificationDigits,
        qualificationComplete:
            trigger.qualificationComplete,
        runLength: trigger.runLength,
        occurredDuringCooldown:
            trigger.occurredDuringCooldown,
        evidenceIntegrity: tickEvidenceIntegrity(
            trigger.evidenceIntegrity,
        ),
        evidenceContinuity: continuityEvidence(
            trigger.evidenceContinuity,
        ),
        continuityHeuristic: continuityHeuristic(
            trigger.continuityHeuristic,
        ),
        eligibilityVerified:
            trigger.eligibilityVerified,
        evidenceValid: trigger.evidenceValid,
        identityStatus: identityStatus(
            trigger.identityStatus,
        ),
        overlapPolicy: overlapPolicy(
            trigger.overlapPolicy,
        ),
        eligibility: {
            status: eligibilityStatus(
                metadata.exchangeOpen === true &&
                    metadata.tradingSuspended ===
                        false &&
                    metadata.contractSupported ===
                        true
                    ? 'ELIGIBLE'
                    : 'INELIGIBLE',
            ),
            exchangeOpen: metadata.exchangeOpen,
            tradingSuspended:
                metadata.tradingSuspended,
            contractSupported:
                metadata.contractSupported,
        },
    });
