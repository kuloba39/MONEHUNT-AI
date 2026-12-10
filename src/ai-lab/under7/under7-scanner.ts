import {
    getUnder7MarketBlockingReasons,
    getUnder7MarketPendingEvidence,
    isUnder7MarketEligible,
    resolveUnder7MarketMetadata,
    Under7MarketMetadataInput,
} from './under7-market';
import {
    Under7TriggerRecordStoreLike,
    under7TriggerFromRecord,
} from './under7-trigger-records';
import {
    buildUnder7ShadowDiagnostics,
    createUnder7HistoryOrderingNote,
    createUnder7ShadowNotes,
} from './under7-shadow';
import {
    openUnder7EvidenceDatabase,
    UNDER7_LIFECYCLE_EVENTS_STORE,
    UNDER7_LIFECYCLE_EVENT_ID_INDEX,
    UNDER7_META_STORE,
} from './under7-persistence-schema';
import { UNDER7_EVIDENCE_DB_NAME } from './under7-persistence-types';
import {
    Under7TickFeedResult,
    Under7TickLedger,
} from './under7-ticks';
import {
    Under7LifecycleAuditDiagnostics,
    Under7LifecycleAuditStore,
    Under7LifecycleEvent,
    Under7LifecycleEventInput,
    Under7LifecycleHistoryEntry,
    Under7LifecycleResetResult,
    Under7ObservationBatch,
    Under7ObservedSignal,
    UNDER7_AUTHORIZED_SLOTS,
    UNDER7_LIFECYCLE_EVENT_LIMIT,
} from './under7-lifecycle';
import { claimUnder7FeedIngress } from './under7-feed';
import {
    UNDER7_DEFAULT_MARKET,
    UNDER7_MIN_ACCEPTED_TICKS,
    UNDER7_SUPPORTED_MARKETS,
    Under7HistoryOrdering,
    Under7MarketFreshness,
    Under7MarketFreshnessReason,
    Under7TickEvidenceIntegrity,
    Under7MarketMetadata,
    Under7RawTick,
    Under7RejectedTick,
    Under7ShadowMarketState,
    Under7ShadowScannerState,
    Under7ShadowStatus,
    Under7Trigger,
} from './under7-types';

/*
 * Multi-market observation-only scanner.
 * Every supported market owns an independent ledger, metadata record
 * and history-ordering state. This module never produces executable signals.
 */

export type Under7ShadowListener = (
    state: Under7ShadowScannerState,
) => void;

export interface Under7ShadowScannerOptions {
    focusMarket?: string;
    metadata?: Under7MarketMetadataInput;
    recordStore?: Under7TriggerRecordStoreLike;
}

export interface Under7HistoryFeedSummary {
    accepted: number;
    rejected: number;
    triggers: number;
    ordering: Under7HistoryOrdering;
}

type SupportedMarket = typeof UNDER7_SUPPORTED_MARKETS[number];

const isSupportedMarket = (
    market: unknown,
): market is SupportedMarket =>
    typeof market === 'string' &&
    (UNDER7_SUPPORTED_MARKETS as readonly string[]).includes(market);

type ScannerLifecycleBatch = {
    batchId: string;
    generation: number;
    generationId: string;
    market: string;
    position: number;
    executable: false;
    eligible: boolean;
    signal: Under7ObservedSignal | null;
    replacement: Under7ObservedSignal | null;
    replacementEligible: boolean;
    evidence: Under7Trigger | null;
};

const lifecycleEventId = (ordinal: number): string => {
    try {
        if (
            typeof crypto !== 'undefined' &&
            typeof crypto.randomUUID === 'function'
        ) {
            return crypto.randomUUID();
        }
    } catch {
        // Use a process-local unique fallback when Web Crypto is unavailable.
    }

    return `${Date.now().toString(36)}-${ordinal.toString(36)}-${Math.random()
        .toString(36)
        .slice(2)}`;
};

const snapshotTrigger = (
    trigger: Under7Trigger,
): Under7Trigger => Object.freeze({
    ...trigger,
    digits: Object.freeze([
        ...trigger.digits,
    ]) as unknown as [number, number, number],
    epochs: Object.freeze([
        ...trigger.epochs,
    ]) as unknown as [number, number, number],
    qualificationDigits:
        trigger.qualificationDigits === null
            ? null
            : Object.freeze([
                ...trigger.qualificationDigits,
            ]) as unknown as number[],
});

const lifecycleRequestResult = <T>(
    request: IDBRequest<T>,
): Promise<T> =>
    new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(
            request.error ??
                new Error('Under7 lifecycle database request failed.'),
        );
    });

const lifecycleTransactionDone = (
    transaction: IDBTransaction,
): Promise<void> =>
    new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(
            transaction.error ??
                new Error('Under7 lifecycle transaction aborted.'),
        );
        transaction.onerror = () => reject(
            transaction.error ??
                new Error('Under7 lifecycle transaction failed.'),
        );
    });

/*
 * This persistence writer is module-private and is never exposed by the
 * trigger-record adapter or the scanner API. Rows are append-only, globally
 * sequenced within the Under7 database, and refused at capacity without
 * evicting prior audit history.
 */
class ScannerOwnedLifecycleAuditStore
    implements Under7LifecycleAuditStore
{
    private readonly factory: IDBFactory | null;

    private database: IDBDatabase | null = null;

    private opening: Promise<IDBDatabase> | null = null;

    constructor() {
        let factory: IDBFactory | null = null;
        try {
            factory = typeof indexedDB === 'undefined'
                ? null
                : indexedDB;
        } catch {
            factory = null;
        }
        this.factory = factory;
    }

    async appendLifecycleEvent(
        event: Under7LifecycleEventInput,
    ): Promise<{
        persisted: boolean;
        sequence: number | null;
        error: string | null;
    }> {
        return this.appendLifecycleEventAtomic(event);

        /* Obsolete writer retained only as historical context; unreachable. */
        /*
        try {
            const database = await this.requireDatabase();
            transaction = database.transaction(
                [
                    UNDER7_LIFECYCLE_EVENTS_STORE,
                    UNDER7_META_STORE,
                ],
                'readwrite',
            );
            const done = lifecycleTransactionDone(transaction);
            completion = done;
            const events = transaction.objectStore(
                UNDER7_LIFECYCLE_EVENTS_STORE,
            );
            const meta = transaction.objectStore(
                UNDER7_META_STORE,
            );
            const existing = await lifecycleRequestResult(
                events
                    .index(UNDER7_LIFECYCLE_EVENT_ID_INDEX)
                    .get(event.eventId),
            ) as Under7LifecycleEvent | undefined;

            if (existing) {
                await done;
                return {
                    persisted: true,
                    sequence: existing.sequence,
                    error: null,
                };
            }

            const previous = await lifecycleRequestResult(
                meta.get('lifecycleSequence'),
            ) as { key: string; value: string } | undefined;
            const sequence = previous ? Number(previous.value) : 0;
            const lastEvent = await lifecycleRequestResult(
                events.openKeyCursor(null, 'prev'),
            );
            const lastSequence = lastEvent
                ? Number(lastEvent.key)
                : 0;

            if (
                !Number.isSafeInteger(sequence) ||
                sequence < 0 ||
                sequence !== lastSequence ||
                sequence >= UNDER7_LIFECYCLE_EVENT_LIMIT
            ) {
                try {
                    transaction.abort();
                } catch {
                    // It may already have become inactive.
                }
                await done.catch(() => undefined);
                return {
                    persisted: false,
                    sequence: null,
                    error:
                        sequence >= UNDER7_LIFECYCLE_EVENT_LIMIT
                            ? 'Under7 lifecycle history limit reached; no history was removed.'
                            : 'Under7 lifecycle sequence metadata does not match the append-only event log.',
                };
            }

            const nextSequence = sequence + 1;
            events.add({ ...event, sequence: nextSequence });
            meta.put({
                key: 'lifecycleSequence',
                value: String(nextSequence),
            });
            await done;

            return {
                persisted: true,
                sequence: nextSequence,
                error: null,
            };
        } catch (error) {
            if (transaction) {
                try {
                    transaction.abort();
                } catch {
                    // It may already have completed or aborted.
                }
                await completion?.catch(() => undefined);
            }
            return {
                persisted: false,
                sequence: null,
                error: error instanceof Error
                    ? error.message
                    : String(error),
            };
        }
        */
    }

    private async appendLifecycleEventAtomic(
        event: Under7LifecycleEventInput,
    ): Promise<{
        persisted: boolean;
        sequence: number | null;
        error: string | null;
    }> {
        try {
            const database = await this.requireDatabase();
            return await new Promise(resolve => {
                let result = {
                    persisted: false,
                    sequence: null as number | null,
                    error: 'Under7 lifecycle transaction failed.' as string | null,
                };
                let settled = false;
                let requestFailure: string | null = null;
                const transaction = database.transaction(
                    [
                        UNDER7_LIFECYCLE_EVENTS_STORE,
                        UNDER7_META_STORE,
                    ],
                    'readwrite',
                );
                const settle = (next: typeof result) => {
                    if (settled) return;
                    settled = true;
                    resolve(next);
                };
                transaction.oncomplete = () => {
                    if (requestFailure !== null) {
                        settle({
                            persisted: false,
                            sequence: null,
                            error: requestFailure,
                        });
                        return;
                    }

                    settle(result.sequence === null
                        ? result
                        : {
                            persisted: true,
                            sequence: result.sequence,
                            error: null,
                        });
                };
                transaction.onerror = () => {
                    requestFailure = transaction.error
                        ? `${transaction.error.name}: ${transaction.error.message}`
                        : 'Under7 lifecycle transaction failed.';
                    settle({
                        persisted: false,
                        sequence: null,
                        error: requestFailure,
                    });
                };
                transaction.onabort = () => {
                    settle({
                        persisted: false,
                        sequence: null,
                        error: requestFailure ??
                            (transaction.error
                                ? `${transaction.error.name}: ${transaction.error.message}`
                                : 'Under7 lifecycle transaction was aborted.'),
                    });
                };

                const events = transaction.objectStore(
                    UNDER7_LIFECYCLE_EVENTS_STORE,
                );
                const meta = transaction.objectStore(
                    UNDER7_META_STORE,
                );
                const existing = events
                    .index(UNDER7_LIFECYCLE_EVENT_ID_INDEX)
                    .get(event.eventId);
                existing.onerror = () => {
                    requestFailure = existing.error?.message ??
                        'Under7 lifecycle event lookup failed.';
                };
                existing.onsuccess = () => {
                    if (existing.result) {
                        result = {
                            persisted: true,
                            sequence: existing.result.sequence,
                            error: null,
                        };
                        return;
                    }

                    const previous = meta.get('lifecycleSequence');
                    previous.onerror = () => {
                        requestFailure = previous.error?.message ??
                            'Under7 lifecycle sequence lookup failed.';
                    };
                    previous.onsuccess = () => {
                        const sequence = previous.result
                            ? Number(previous.result.value)
                            : 0;
                        if (
                            !Number.isSafeInteger(sequence) ||
                            sequence < 0 ||
                            sequence >= UNDER7_LIFECYCLE_EVENT_LIMIT
                        ) {
                                result = {
                                    persisted: false,
                                    sequence: null,
                                    error:
                                        sequence >=
                                            UNDER7_LIFECYCLE_EVENT_LIMIT
                                            ? 'Under7 lifecycle history limit reached; no history was removed.'
                                            : 'Under7 lifecycle sequence metadata is invalid.',
                                };
                                transaction.abort();
                                return;
                        }

                        const lastEvent = events.openKeyCursor(
                            null,
                            'prev',
                        );
                        lastEvent.onerror = () => {
                            requestFailure = lastEvent.error?.message ??
                                'Under7 lifecycle event ordering lookup failed.';
                        };
                        lastEvent.onsuccess = () => {
                            const lastKey = lastEvent.result?.key;
                            const lastSequence = lastKey === undefined
                                ? 0
                                : Number(lastKey);
                            if (
                                !Number.isSafeInteger(lastSequence) ||
                                lastSequence < 0 ||
                                sequence !== lastSequence
                            ) {
                                result = {
                                    persisted: false,
                                    sequence: null,
                                    error:
                                        'Under7 lifecycle sequence metadata does not match the append-only event log.',
                                };
                                transaction.abort();
                                return;
                            }

                            const nextSequence = sequence + 1;
                            let addRequest: IDBRequest;
                            let metaRequest: IDBRequest;
                            try {
                                addRequest = events.add({
                                    ...event,
                                    sequence: nextSequence,
                                });
                                metaRequest = meta.put({
                                    key: 'lifecycleSequence',
                                    value: String(nextSequence),
                                });
                            } catch (error) {
                                result = {
                                    persisted: false,
                                    sequence: null,
                                    error: error instanceof Error
                                        ? error.message
                                        : String(error),
                                };
                                transaction.abort();
                                return;
                            }
                            addRequest.onerror = () => {
                                requestFailure = addRequest.error?.message ??
                                    'Under7 lifecycle event append failed.';
                            };
                            metaRequest.onerror = () => {
                                requestFailure = metaRequest.error?.message ??
                                    'Under7 lifecycle sequence update failed.';
                            };
                            result = {
                                persisted: false,
                                sequence: nextSequence,
                                error: null,
                            };
                        };

                    };
                };
            });
        } catch (error) {
            return {
                persisted: false,
                sequence: null,
                error: error instanceof Error
                    ? error.message
                    : String(error),
            };
        }
    }

    async getLifecycleEvents(): Promise<
        readonly Under7LifecycleEvent[]
    > {
        const database = await this.requireDatabase();
        const transaction = database.transaction(
            [UNDER7_LIFECYCLE_EVENTS_STORE],
            'readonly',
        );
        const done = lifecycleTransactionDone(transaction);
        const events = await lifecycleRequestResult(
            transaction
                .objectStore(UNDER7_LIFECYCLE_EVENTS_STORE)
                .getAll(),
        ) as Under7LifecycleEvent[];
        await done;

        if (
            events.length > UNDER7_LIFECYCLE_EVENT_LIMIT ||
            events.some(event =>
                !Number.isSafeInteger(event.sequence) ||
                event.sequence < 1 ||
                !Number.isSafeInteger(event.generation) ||
                event.generation < 0 ||
                typeof event.eventId !== 'string' ||
                typeof event.generationId !== 'string' ||
                ![
                    'BATCH_CREATED',
                    'SIGNAL_ASSOCIATED',
                    'SLOT_OBSERVED',
                    'EVIDENCE_VALIDATED',
                    'ELIGIBILITY_GRANTED',
                    'ELIGIBILITY_REJECTED',
                    'ELIGIBILITY_REVOKED',
                    'REPLACEMENT_REGISTERED',
                    'REPLACEMENT_ACTIVATED',
                    'GENERATION_INVALIDATED',
                ].includes(event.kind) ||
                typeof event.occurredAt !== 'string' ||
                (event.batchId !== null &&
                    typeof event.batchId !== 'string') ||
                (event.relatedBatchId !== null &&
                    typeof event.relatedBatchId !== 'string') ||
                (event.market !== null &&
                    typeof event.market !== 'string') ||
                (event.triggerId !== null &&
                    typeof event.triggerId !== 'string') ||
                (event.triggerEvidence !== null &&
                    (typeof event.triggerEvidence !== 'object' ||
                        event.triggerEvidence.id !== event.triggerId ||
                        event.triggerEvidence.market !== event.market)) ||
                (event.triggerRecordPersistence !== undefined &&
                    event.triggerRecordPersistence !== 'PERSISTED' &&
                    event.triggerRecordPersistence !== 'FAILED' &&
                    event.triggerRecordPersistence !== 'UNAVAILABLE' &&
                    event.triggerRecordPersistence !== 'UNTRUSTED') ||
                (event.affectedBatchIds !== undefined &&
                    (!Array.isArray(event.affectedBatchIds) ||
                        event.affectedBatchIds.some(
                            value => typeof value !== 'string',
                        ))) ||
                (event.affectedTriggerIds !== undefined &&
                    (!Array.isArray(event.affectedTriggerIds) ||
                        event.affectedTriggerIds.some(
                            value => typeof value !== 'string',
                        ))),
            )
        ) {
            throw new Error(
                'Under7 lifecycle history contains invalid or over-limit rows.',
            );
        }

        const ordered = events.sort(
            (left, right) => left.sequence - right.sequence,
        );
        if (
            ordered.some(
                (event, index) => event.sequence !== index + 1,
            )
        ) {
            throw new Error(
                'Under7 lifecycle event ordering is incomplete or corrupt.',
            );
        }

        return ordered;
    }

    async close(): Promise<void> {
        if (this.database) {
            this.database.close();
            this.database = null;
            this.opening = null;
        }
    }

    private requireDatabase(): Promise<IDBDatabase> {
        if (this.database) return Promise.resolve(this.database);
        if (this.opening) return this.opening;
        if (!this.factory) {
            return Promise.reject(
                new Error(
                    'IndexedDB is unavailable for Under7 lifecycle history.',
                ),
            );
        }

        this.opening = openUnder7EvidenceDatabase(
            this.factory,
            UNDER7_EVIDENCE_DB_NAME,
        ).then(database => {
            this.database = database;
            return database;
        }).finally(() => {
            this.opening = null;
        });
        return this.opening;
    }
}

/*
 * This mutator is deliberately private to this module and is held in an
 * ECMAScript private field by Under7ShadowScanner. No public lifecycle object
 * or caller-supplied eligibility assertion crosses the scanner boundary.
 */
class ScannerOwnedObservationLifecycle {
    private readonly batches = new Map<
        string,
        ScannerLifecycleBatch
    >();

    private readonly events: Under7LifecycleEventInput[] = [];

    private readonly eventStates = new Map<
        string,
        'PENDING' | 'PERSISTED' | 'FAILED'
    >();

    private generation = 0;

    private resetPending = false;

    private readonly sessionId = lifecycleEventId(0);

    private generationId = `${this.sessionId}|0`;

    private readonly nextPositionByMarket = new Map<
        string,
        number
    >();

    private readonly batchOrdinalByMarket = new Map<
        string,
        number
    >();

    private eventOrdinal = 0;

    private readonly activeBatchByMarket = new Map<
        string,
        string
    >();

    private auditStore: Under7LifecycleAuditStore | null = null;

    private auditQueue: Promise<void> = Promise.resolve();

    private readonly eligibilityUpdates = new Set<
        Promise<void>
    >();

    private readonly triggerRegistrations = new Set<Promise<void>>();

    private lastError: string | null = null;

    private overflowFailures = 0;

    private historyReadFailures = 0;

    private quarantined = false;

    private pendingGenerationReset: {
        event: Under7LifecycleEventInput;
        targetGeneration: number;
        targetGenerationId: string;
    } | null = null;

    setAuditStore(
        store: Under7LifecycleAuditStore | null,
    ): void {
        this.auditStore = store;

        if (store) {
            for (const event of this.events) {
                if (
                    this.eventStates.get(event.eventId) !==
                    'PERSISTED'
                ) {
                    void this.persistEvent(event);
                }
            }
        }
    }

    recordScannerTrigger(
        trigger: Under7Trigger,
        market: string,
        freshness: Under7MarketFreshness,
        generation: number,
        triggerRecordPersistence:
            | Under7LifecycleEventInput['triggerRecordPersistence']
            | Promise<{ persisted: boolean; error: string | null }>,
    ): void {
        if (
            triggerRecordPersistence !== null &&
            typeof triggerRecordPersistence === 'object' &&
            typeof (triggerRecordPersistence as { then?: unknown }).then ===
                'function'
        ) {
            const registration = triggerRecordPersistence.then(result =>
                this.recordScannerTrigger(
                    trigger,
                    market,
                    freshness,
                    generation,
                    result.persisted ? 'PERSISTED' : 'FAILED',
                ),
            ).catch(error => {
                this.quarantined = true;
                this.lastError = this.errorText(error);
            });
            this.triggerRegistrations.add(registration);
            void registration.finally(() =>
                this.triggerRegistrations.delete(registration),
            );
            return;
        }

        if (
            this.events.length + 5 >
                UNDER7_LIFECYCLE_EVENT_LIMIT ||
            this.batches.size >= UNDER7_LIFECYCLE_EVENT_LIMIT
        ) {
            this.overflowFailures += 1;
            this.lastError =
                'Under7 lifecycle history capacity reached; no history was removed.';
            return;
        }

        const position = this.nextPositionByMarket.get(market) ?? 0;
        const ordinal = this.batchOrdinalByMarket.get(market) ?? 0;
        this.batchOrdinalByMarket.set(market, ordinal + 1);
        const generationId = this.generationId;
        const batchId = [
            'under7-batch',
            generationId,
            market,
            position,
            ordinal,
        ].join('|');
        this.nextPositionByMarket.set(market, position + 1);

        const batch: ScannerLifecycleBatch = {
            batchId,
            generation,
            generationId,
            market,
            position,
            executable: false,
            eligible: false,
            signal: null,
            replacement: null,
            replacementEligible: false,
            evidence: null,
        };
        this.batches.set(batchId, batch);
        this.appendEvent({
            generation,
            generationId,
            batchId,
            relatedBatchId: null,
            market,
            triggerId: trigger.id,
            kind: 'BATCH_CREATED',
            reason: null,
            triggerEvidence: null,
        });

        const signal: Under7ObservedSignal = {
            triggerId: trigger.id,
            authorizedSlots: UNDER7_AUTHORIZED_SLOTS,
            observedSlots: [],
        };
        batch.signal = signal;
        this.appendEvent({
            generation,
            generationId,
            batchId,
            relatedBatchId: null,
            market,
            triggerId: trigger.id,
            kind: 'SIGNAL_ASSOCIATED',
            reason: null,
            triggerEvidence: null,
        });

        const activeBatchId = this.activeBatchByMarket.get(market);
        const active = activeBatchId
            ? this.batches.get(activeBatchId)
            : undefined;
        if (!active) {
            this.activeBatchByMarket.set(market, batchId);
        } else if (
            active.generation === generation &&
            active.market === market &&
            batch.position === active.position + 1 &&
            (!active.replacement || !active.replacementEligible)
        ) {
            active.replacement = signal;
            active.replacementEligible = true;
            this.appendEvent({
                generation,
                generationId,
                batchId: active.batchId,
                relatedBatchId: batchId,
                market,
                triggerId: trigger.id,
                kind: 'REPLACEMENT_REGISTERED',
                reason: null,
                triggerEvidence: null,
            });
        }

        batch.evidence = trigger;
        this.appendEvent({
            generation,
            generationId,
            batchId,
            relatedBatchId: null,
            market,
            triggerId: trigger.id,
            kind: 'EVIDENCE_VALIDATED',
            reason: null,
            triggerEvidence: trigger,
            triggerRecordPersistence:
                (triggerRecordPersistence as
                    Under7LifecycleEventInput['triggerRecordPersistence']) ??
                    'UNAVAILABLE',
        });

        const eligible =
            !this.quarantined &&
            generation === this.generation &&
            batch.generation === generation &&
            batch.market === market &&
            trigger.market === market &&
            this.isCanonicalTrigger(trigger) &&
            freshness === 'FRESH' &&
            trigger.qualificationComplete === true &&
            trigger.eligibilityVerified === true &&
            trigger.evidenceValid === true &&
            trigger.evidenceContinuity ===
                'VERIFIED_CONTINUOUS' &&
            trigger.overlapPolicy === 'RECORD_ALL' &&
            trigger.identityStatus === 'CANONICAL' &&
            triggerRecordPersistence === 'PERSISTED' &&
            active !== undefined &&
            active.generation === generation &&
            active.market === market &&
            batch.position === active.position + 1 &&
            active.replacement?.triggerId === trigger.id &&
            active.replacementEligible;

        const eligibilityEvent = this.appendEvent({
            generation,
            generationId,
            batchId,
            relatedBatchId: active?.batchId ?? null,
            market,
            triggerId: trigger.id,
            kind: eligible
                ? 'ELIGIBILITY_GRANTED'
                : 'ELIGIBILITY_REJECTED',
            reason: eligible
                ? null
                : this.quarantined
                    ? 'GENERATION_INVALIDATION_PENDING'
                    : triggerRecordPersistence !== 'PERSISTED'
                        ? 'TRIGGER_RECORD_NOT_DURABLE'
                        : 'SCANNER_VALIDATION_OR_NEXT_BATCH_REQUIREMENT_FAILED',
            triggerEvidence: null,
        });

        if (eligible) {
            const update = eligibilityEvent.then(persisted => {
                if (
                    persisted &&
                    this.generation === generation &&
                    this.getAuditDiagnostics().status === 'DURABLE' &&
                    this.batches.get(batchId) === batch &&
                    this.activeBatchByMarket.get(market) ===
                        active?.batchId &&
                    active?.replacement?.triggerId === trigger.id
                ) {
                    batch.eligible = true;
                }
            });
            this.eligibilityUpdates.add(update);
            void update.finally(() => {
                this.eligibilityUpdates.delete(update);
            });
        }
    }

    async invalidateMarket(
        market: string,
        reason: string,
    ): Promise<boolean> {
        this.quarantined = true;
        const persistence = [] as Promise<boolean>[];
        const affected = Array.from(this.batches.values())
            .filter(batch => batch.market === market);
        const activeId = this.activeBatchByMarket.get(market);
        const active = activeId
            ? this.batches.get(activeId)
            : undefined;

        for (const batch of affected) {
            const wasCandidate =
                active?.replacement?.triggerId ===
                (batch.evidence?.id ?? batch.signal?.triggerId);
            if (batch.eligible || wasCandidate) {
                persistence.push(this.appendEvent({
                    generation: batch.generation,
                    generationId: batch.generationId,
                    batchId: batch.batchId,
                    relatedBatchId: active?.batchId ?? null,
                    market,
                    triggerId:
                        batch.evidence?.id ??
                        batch.signal?.triggerId ??
                        null,
                    kind: 'ELIGIBILITY_REVOKED',
                    reason,
                    triggerEvidence: batch.evidence,
                }));
            }
            batch.eligible = false;
        }

        if (active) {
            active.replacementEligible = false;
            this.nextPositionByMarket.set(
                market,
                active.position + 1,
            );
        } else {
            this.nextPositionByMarket.set(market, 0);
        }

        const durable = (await Promise.all(persistence)).every(Boolean);
        if (durable && this.canReleaseQuarantine()) {
            this.quarantined = false;
        }
        return durable;
    }

    async invalidateAllMarkets(reason: string): Promise<boolean> {
        const markets = new Set(
            Array.from(this.batches.values(), batch => batch.market),
        );
        const results = await Promise.all(
            Array.from(markets, market =>
                this.invalidateMarket(market, reason),
            ),
        );
        return results.every(Boolean);
    }

    async resetForGeneration(
        generation: number,
        reason: string,
    ): Promise<Under7LifecycleResetResult> {
        if (this.pendingGenerationReset) {
            const retried = await this.retryPendingGenerationReset();
            if (!retried.durable || generation <= retried.generation) {
                return retried;
            }
        }

        const invalidatedGeneration = this.generation;
        const invalidatedGenerationId = this.generationId;
        const batches = Array.from(this.batches.values());
        const event: Under7LifecycleEventInput = Object.freeze({
            eventId: lifecycleEventId(++this.eventOrdinal),
            generation: invalidatedGeneration,
            generationId: invalidatedGenerationId,
            batchId: null,
            relatedBatchId: null,
            market: null,
            triggerId: null,
            kind: 'GENERATION_INVALIDATED',
            reason,
            occurredAt: new Date().toISOString(),
            triggerEvidence: null,
            affectedBatchIds: batches.map(batch => batch.batchId),
            affectedTriggerIds: batches.flatMap(batch => {
                const triggerId =
                    batch.evidence?.id ??
                    batch.signal?.triggerId ??
                    null;
                return triggerId === null ? [] : [triggerId];
            }),
        });

        for (const batch of batches) {
            batch.eligible = false;
            batch.replacementEligible = false;
        }
        this.quarantined = true;
        this.eventStates.set(event.eventId, 'PENDING');
        if (this.events.length < UNDER7_LIFECYCLE_EVENT_LIMIT) {
            this.events.push(event);
        } else {
            this.overflowFailures += 1;
            this.lastError =
                'Under7 lifecycle history limit reached; generation invalidation is pending and no history was removed.';
        }
        this.pendingGenerationReset = {
            event,
            targetGeneration: generation,
            targetGenerationId: `${this.sessionId}|${generation}`,
        };

        return this.retryPendingGenerationReset();
    }

    async retryPendingGenerationReset(): Promise<Under7LifecycleResetResult> {
        const pending = this.pendingGenerationReset;
        if (!pending) {
            return {
                durable: true,
                generation: this.generation,
                error: null,
            };
        }

        const persisted = await this.persistEvent(pending.event);
        if (!persisted) {
            return {
                durable: false,
                generation: pending.targetGeneration,
                error: this.lastError ??
                    'Generation invalidation is not durable.',
            };
        }

        this.generation = pending.targetGeneration;
        this.generationId = pending.targetGenerationId;
        this.nextPositionByMarket.clear();
        this.batchOrdinalByMarket.clear();
        this.activeBatchByMarket.clear();
        this.batches.clear();
        this.quarantined = false;
        this.pendingGenerationReset = null;

        return {
            durable: true,
            generation: this.generation,
            error: null,
        };
    }

    getBatches(): readonly Under7ObservationBatch[] {
        return Array.from(this.batches.values(), batch =>
            Object.freeze({
                batchId: batch.batchId,
                generation: batch.generation,
                generationId: batch.generationId,
                market: batch.market,
                position: batch.position,
                executable: false as const,
                eligible: batch.eligible,
                signal: batch.signal
                    ? Object.freeze({
                        ...batch.signal,
                        authorizedSlots: [...batch.signal.authorizedSlots],
                        observedSlots: [...batch.signal.observedSlots],
                    })
                    : null,
                replacement: batch.replacement
                    ? Object.freeze({
                        ...batch.replacement,
                        authorizedSlots: [...batch.replacement.authorizedSlots],
                        observedSlots: [...batch.replacement.observedSlots],
                    })
                    : null,
                replacementEligible: batch.replacementEligible,
            }),
        );
    }

    async getHistory(): Promise<
        readonly Under7LifecycleHistoryEntry[]
    > {
        let persisted: readonly Under7LifecycleEvent[] = [];

        if (this.auditStore) {
            try {
                persisted = await this.auditStore.getLifecycleEvents();
            } catch (error) {
                this.historyReadFailures += 1;
                this.lastError = this.errorText(error);
            }
        }

        const byId = new Map<string, Under7LifecycleHistoryEntry>();
        for (const event of persisted) {
            byId.set(event.eventId, {
                ...event,
                persistence: 'PERSISTED',
            });
        }
        for (const event of this.events) {
            if (!byId.has(event.eventId)) {
                byId.set(event.eventId, {
                    ...event,
                    sequence: null,
                    persistence:
                        this.eventStates.get(event.eventId) ??
                        'FAILED',
                });
            }
        }
        if (
            this.pendingGenerationReset &&
            !byId.has(
                this.pendingGenerationReset.event.eventId,
            )
        ) {
            const event = this.pendingGenerationReset.event;
            byId.set(event.eventId, {
                ...event,
                sequence: null,
                persistence:
                    this.eventStates.get(event.eventId) ??
                    'FAILED',
            });
        }

        return Array.from(byId.values()).sort(
            (left, right) => {
                if (
                    left.sequence !== null &&
                    right.sequence !== null
                ) {
                    return left.sequence - right.sequence;
                }
                if (left.sequence !== null) return -1;
                if (right.sequence !== null) return 1;
                return 0;
            },
        ).map(event => Object.freeze({
            ...event,
            triggerEvidence: event.triggerEvidence
                ? snapshotTrigger(event.triggerEvidence)
                : null,
        }));
    }

    async flushAudit(): Promise<void> {
        while (this.triggerRegistrations.size > 0) {
            await Promise.all(Array.from(this.triggerRegistrations));
            await this.auditQueue;
        }
        await this.auditQueue;
        await Promise.all(Array.from(this.eligibilityUpdates));
    }

    async retryFailedAuditEvents(): Promise<boolean> {
        const failedEvents = this.events.filter(
            event =>
                this.eventStates.get(event.eventId) === 'FAILED' &&
                event.eventId !==
                    this.pendingGenerationReset?.event.eventId,
        );
        for (const event of failedEvents) {
            await this.persistEvent(event);
        }

        if (this.pendingGenerationReset) {
            await this.retryPendingGenerationReset();
        }

        await this.flushAudit();
        if (this.canReleaseQuarantine()) {
            this.quarantined = false;
        }
        return this.getAuditDiagnostics().status === 'DURABLE';
    }

    private canReleaseQuarantine(): boolean {
        return (
            this.pendingGenerationReset === null &&
            Array.from(this.eventStates.values()).every(
                state => state === 'PERSISTED',
            ) &&
            this.overflowFailures === 0 &&
            this.historyReadFailures === 0
        );
    }

    getAuditDiagnostics(): Under7LifecycleAuditDiagnostics {
        const pending = Array.from(this.eventStates.values())
            .filter(state => state === 'PENDING').length;
        const persisted = Array.from(this.eventStates.values())
            .filter(state => state === 'PERSISTED').length;
        const failed = this.overflowFailures +
            this.historyReadFailures +
            Array.from(this.eventStates.values())
                .filter(state => state === 'FAILED').length;

        return {
            status: !this.auditStore
                ? 'UNAVAILABLE'
                : pending > 0
                    ? 'PENDING'
                    : failed > 0
                        ? 'DEGRADED'
                        : 'DURABLE',
            pending,
            persisted,
            failed,
            lastError: this.lastError,
        };
    }

    private appendEvent(
        event: Omit<Under7LifecycleEventInput, 'eventId' | 'occurredAt'>,
    ): Promise<boolean> {
        if (this.events.length >= UNDER7_LIFECYCLE_EVENT_LIMIT) {
            this.overflowFailures += 1;
            this.lastError =
                'Under7 lifecycle in-memory history limit reached; no history was removed.';
            return Promise.resolve(false);
        }

        const complete: Under7LifecycleEventInput = Object.freeze({
            ...event,
            eventId: lifecycleEventId(++this.eventOrdinal),
            occurredAt: new Date().toISOString(),
        });
        this.events.push(complete);

        if (!this.auditStore) {
            this.eventStates.set(complete.eventId, 'FAILED');
            this.lastError =
                'Lifecycle audit persistence is unavailable.';
            return Promise.resolve(false);
        }

        return this.persistEvent(complete);
    }

    private persistEvent(
        event: Under7LifecycleEventInput,
    ): Promise<boolean> {
        if (!this.auditStore) {
            this.eventStates.set(event.eventId, 'FAILED');
            this.lastError =
                'Lifecycle audit persistence is unavailable.';
            return Promise.resolve(false);
        }

        this.eventStates.set(event.eventId, 'PENDING');
        const store = this.auditStore;
        const operation = this.auditQueue.then(async () => {
            try {
                const result = await store.appendLifecycleEvent(event);
                if (result.persisted && result.sequence !== null) {
                    this.eventStates.set(event.eventId, 'PERSISTED');
                    return true;
                }

                this.eventStates.set(event.eventId, 'FAILED');
                this.lastError = result.error ??
                    'Lifecycle event was not durably persisted.';
                return false;
            } catch (error) {
                this.eventStates.set(event.eventId, 'FAILED');
                this.lastError = this.errorText(error);
                return false;
            }
        });
        this.auditQueue = operation.then(() => undefined);
        return operation;
    }

    private isCanonicalTrigger(trigger: Under7Trigger): boolean {
        return (
            trigger.epochs.length === 3 &&
            trigger.id ===
                `under7|${trigger.market}|${trigger.epochs[0]}|${trigger.epochs[1]}|${trigger.epochs[2]}`
        );
    }

    private errorText(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}

export class Under7ShadowScanner {
    private focusMarket: SupportedMarket;

    private readonly metadataByMarket =
        new Map<string, Under7MarketMetadata>();

    private readonly ledgers =
        new Map<string, Under7TickLedger>();

    private readonly historyOrderingByMarket =
        new Map<string, Under7HistoryOrdering>();

    private readonly metadataGenerationByMarket =
        new Map<string, number>();

    private readonly freshnessByMarket =
        new Map<string, Under7MarketFreshness>();

    private readonly freshnessReasonByMarket =
        new Map<string, Under7MarketFreshnessReason>();

    private generation = 0;

    private readonly listeners =
        new Set<Under7ShadowListener>();

    private recordStore: Under7TriggerRecordStoreLike | null;

    readonly #lifecyclePersistence =
        new ScannerOwnedLifecycleAuditStore();

    readonly #lifecycle = new ScannerOwnedObservationLifecycle();

    readonly #trustedIngress: boolean;

    private state: Under7ShadowScannerState;

    private resetPending = false;

    constructor(
        options: Under7ShadowScannerOptions = {},
        feedOwner?: object,
    ) {
        this.#trustedIngress = feedOwner !== undefined &&
            claimUnder7FeedIngress(feedOwner);
        this.focusMarket = isSupportedMarket(options.focusMarket)
            ? options.focusMarket
            : UNDER7_DEFAULT_MARKET;
        this.recordStore = options.recordStore ?? null;
        this.#lifecycle.setAuditStore(
            {
                appendLifecycleEvent: event =>
                    this.#lifecyclePersistence.appendLifecycleEvent(
                        event,
                    ),
                getLifecycleEvents: () =>
                    this.#lifecyclePersistence.getLifecycleEvents(),
            },
        );

        for (const market of UNDER7_SUPPORTED_MARKETS) {
            const metadataInput =
                market === this.focusMarket
                    ? options.metadata
                    : undefined;

            const metadata = this.buildMetadata(
                market,
                metadataInput,
            );

            this.metadataByMarket.set(market, metadata);
            this.ledgers.set(
                market,
                new Under7TickLedger(market, metadata.pipSize),
            );
            this.historyOrderingByMarket.set(
                market,
                'UNKNOWN',
            );
            this.metadataGenerationByMarket.set(
                market,
                0,
            );
            this.freshnessByMarket.set(
                market,
                'RECOVERING',
            );
            this.freshnessReasonByMarket.set(
                market,
                'INITIAL_EVIDENCE',
            );
        }

        this.state = this.buildState();
    }

    configureMarket(
        market: string,
        input?: Under7MarketMetadataInput,
    ): void {
        if (!isSupportedMarket(market)) {
            return;
        }

        this.focusMarket = market;
        void this.#lifecycle.invalidateMarket(
            market,
            'MARKET_CONFIGURATION_CHANGED',
        );

        const ledger = this.getLedger(market);
        const existingMetadata = this.getMetadata(market);

        const resolved = this.buildMetadata(market, {
            symbol: market,
            name:
                input?.name !== undefined
                    ? input.name
                    : existingMetadata.name,
            market:
                input?.market !== undefined
                    ? input.market
                    : existingMetadata.market,
            pipSize:
                input?.pipSize !== undefined
                    ? input.pipSize
                    : existingMetadata.pipSize,
            exchangeOpen:
                input?.exchangeOpen !== undefined
                    ? input.exchangeOpen
                    : existingMetadata.exchangeOpen,
            tradingSuspended:
                input?.tradingSuspended !== undefined
                    ? input.tradingSuspended
                    : existingMetadata.tradingSuspended,
            contractSupported:
                input?.contractSupported !== undefined
                    ? input.contractSupported
                    : existingMetadata.contractSupported,
        });

        const learnedPipSize = ledger.getPipSize();

        this.metadataByMarket.set(market, {
            ...resolved,
            pipSize:
                learnedPipSize !== null
                    ? learnedPipSize
                    : resolved.pipSize,
        });

        /*
         * Only an explicit metadata input advances the market's metadata
         * generation. A focus-only change never re-verifies evidence.
         */
        if (input !== undefined) {
            this.metadataGenerationByMarket.set(
                market,
                this.generation,
            );
        }

        /*
         * Focus changes never replace or reset a ledger.
         * Existing observations and history-ordering evidence survive.
         */
        this.emit();
    }

    /*
     * Replace a market's metadata with a fresh observation. A changed pip
     * size resets that market's ledger because ticks accepted under the old
     * pip size can never be combined with a different one.
     */
    applyMarketMetadata(
        market: string,
        input: Under7MarketMetadataInput,
    ): void {
        if (!isSupportedMarket(market)) {
            return;
        }

        const resolved = this.buildMetadata(market, {
            ...input,
            symbol: market,
        });
        const existing = this.getMetadata(market);
        const ledger = this.getLedger(market);
        const eligibilityMetadataChanged =
            existing.pipSize !== resolved.pipSize ||
            existing.exchangeOpen !== resolved.exchangeOpen ||
            existing.tradingSuspended !==
                resolved.tradingSuspended ||
            existing.contractSupported !==
                resolved.contractSupported;

        if (eligibilityMetadataChanged) {
            void this.#lifecycle.invalidateMarket(
                market,
                'MARKET_METADATA_CHANGED',
            );
        }

        this.metadataByMarket.set(market, {
            ...resolved,
            name: input.name ?? existing.name,
            market: input.market ?? existing.market,
        });

        this.metadataGenerationByMarket.set(
            market,
            this.generation,
        );

        /*
         * An explicit null pip size means the authoritative pip is no
         * longer known for this generation. Fail closed: drop all evidence
         * accepted under the previous pip rather than carry it forward.
         */
        if (eligibilityMetadataChanged) {
            this.clearMarketEvidenceState(market);
        } else if (
            resolved.pipSize !== null &&
            ledger.getPipSize() === null
        ) {
            this.ledgers.set(
                market,
                new Under7TickLedger(
                    market,
                    resolved.pipSize,
                ),
            );
        }

        this.emit();
    }

    setTriggerRecordStore(
        store: Under7TriggerRecordStoreLike | null,
    ): void {
        this.recordStore = store;
        this.emit();
    }

    async closeLifecycleAudit(): Promise<void> {
        await this.#lifecycle.flushAudit();
        await this.#lifecyclePersistence.close();
    }

    getLifecycleBatches(): readonly Under7ObservationBatch[] {
        return this.#lifecycle.getBatches();
    }

    getLifecycleAuditDiagnostics(): Under7LifecycleAuditDiagnostics {
        return this.#lifecycle.getAuditDiagnostics();
    }

    getLifecycleHistory(): Promise<
        readonly Under7LifecycleHistoryEntry[]
    > {
        return this.#lifecycle.getHistory();
    }

    flushLifecycleAudit(): Promise<void> {
        return this.#lifecycle.flushAudit();
    }

    retryFailedLifecycleEvents(): Promise<boolean> {
        return this.#lifecycle.retryFailedAuditEvents();
    }

    markMarketStale(
        market: string,
        reason: Under7MarketFreshnessReason = 'FEED_OUTAGE',
    ): void {
        if (!isSupportedMarket(market)) return;

        void this.#lifecycle.invalidateMarket(market, reason);
        this.freshnessByMarket.set(market, 'STALE');
        this.freshnessReasonByMarket.set(market, reason);
        this.resetMarketLedger(market);
        this.emit();
    }

    markAllMarketsStale(
        reason: Under7MarketFreshnessReason = 'FEED_OUTAGE',
    ): void {
        for (const market of UNDER7_SUPPORTED_MARKETS) {
            void this.#lifecycle.invalidateMarket(market, reason);
            this.freshnessByMarket.set(market, 'STALE');
            this.freshnessReasonByMarket.set(market, reason);
            this.resetMarketLedger(market);
        }
        this.emit();
    }

    getTriggerRecords() {
        return this.recordStore?.getRecords() ?? [];
    }

    /*
     * D9: an API generation change invalidates all evidence and all
     * generation-bound metadata. Pip size, eligibility and every ledger are
     * cleared; nothing is carried over from the previous connection.
     */
    async resetForGeneration(): Promise<Under7LifecycleResetResult> {
        const targetGeneration = this.generation + 1;
        if (!this.resetPending) {
            this.resetPending = true;

            for (const market of UNDER7_SUPPORTED_MARKETS) {
                const metadata = this.getMetadata(market);

                this.metadataByMarket.set(
                    market,
                    this.buildMetadata(market, {
                        symbol: market,
                        name: metadata.name,
                        market: metadata.market,
                        pipSize: null,
                        exchangeOpen: null,
                        tradingSuspended: null,
                        contractSupported: null,
                    }),
                );

                this.ledgers.set(
                    market,
                    new Under7TickLedger(market, null),
                );
                this.historyOrderingByMarket.set(market, 'UNKNOWN');
                this.metadataGenerationByMarket.set(
                    market,
                    targetGeneration,
                );
                this.freshnessByMarket.set(market, 'RECOVERING');
                this.freshnessReasonByMarket.set(
                    market,
                    'API_GENERATION_RESET',
                );
            }
        }

        const result = await this.#lifecycle.resetForGeneration(
            targetGeneration,
            'API_GENERATION_RESET',
        );
        if (result.durable) {
            this.generation = result.generation;
            this.resetPending = false;
        } else {
            this.resetPending = true;
        }
        this.emit();
        return result;
    }

    initializeGeneration(): void {
        if (this.generation !== 0 || this.resetPending) {
            return;
        }

        this.generation = 1;
        for (const market of UNDER7_SUPPORTED_MARKETS) {
            this.metadataGenerationByMarket.set(market, this.generation);
        }
        this.emit();
    }

    async retryLifecycleAudit(): Promise<Under7LifecycleResetResult> {
        if (!this.resetPending) {
            return {
                durable: true,
                generation: this.generation,
                error: null,
            };
        }

        const result = await this.#lifecycle.retryPendingGenerationReset();
        if (result.durable) {
            this.generation = result.generation;
            this.resetPending = false;
        } else {
            this.resetPending = true;
        }
        this.emit();
        return result;
    }

    async resetMarket(market: string): Promise<Under7LifecycleResetResult> {
        if (!isSupportedMarket(market)) {
            return {
                durable: false,
                generation: this.generation,
                error: 'Unsupported Under7 market.',
            };
        }

        const durable = await this.#lifecycle.invalidateMarket(
            market,
            'MARKET_RESET',
        );

        if (!durable) {
            this.quarantineMarket(market);
            this.emit();
            return {
                durable: false,
                generation: this.generation,
                error: 'Under7 market reset invalidation was not durable.',
            };
        }

        this.clearMarketEvidenceState(market);

        this.emit();
        return {
            durable: true,
            generation: this.generation,
            error: null,
        };
    }

    feedTick(raw: Under7RawTick): Under7TickFeedResult {
        if (this.resetPending) {
            return this.createGenerationInvalidationResult(raw);
        }

        if (!isSupportedMarket(raw?.market)) {
            return this.createUnsupportedMarketResult(raw);
        }

        const ledger = this.getLedger(raw.market);
        const metadata = this.getMetadata(raw.market);
        const result = ledger.feed(
            raw,
            'LIVE_ORDERED',
            this.#trustedIngress &&
                isUnder7MarketEligible(metadata),
        );

        this.updateFreshnessAfterAccepted(
            raw.market,
            result.accepted !== null,
        );

        if (result.accepted) {
            this.metadataByMarket.set(raw.market, {
                ...metadata,
                market: metadata.market,
                pipSize: result.accepted.pipSize,
            });
        }

        this.recordTrigger(result.trigger, raw.market);

        this.emit();

        return result;
    }

    feedHistory(
        ticks: readonly Under7RawTick[],
    ): Under7HistoryFeedSummary {
        if (this.resetPending) {
            return {
                accepted: 0,
                rejected: ticks.length,
                triggers: 0,
                ordering: 'UNKNOWN',
            };
        }
        const source = Array.isArray(ticks)
            ? ticks.slice()
            : [];

        const grouped = new Map<string, Under7RawTick[]>();

        for (const tick of source) {
            if (!isSupportedMarket(tick?.market)) {
                continue;
            }

            const group = grouped.get(tick.market) ?? [];
            group.push(tick);
            grouped.set(tick.market, group);
        }

        /*
         * Validate ordering independently for each market.
         * Never sort the supplied batch. Processing below also preserves
         * the original global order.
         */
        const evidenceIntegrityByMarket =
            new Map<string, Under7TickEvidenceIntegrity>();

        for (const [market, marketTicks] of grouped) {
            const ordering =
                this.resolveHistoryOrdering(marketTicks);

            this.historyOrderingByMarket.set(
                market,
                ordering,
            );

            evidenceIntegrityByMarket.set(
                market,
                ordering === 'VALID'
                    ? 'HISTORY_ORDERED'
                    : ordering,
            );
        }

        let accepted = 0;
        let rejected = 0;
        let triggers = 0;

        for (const tick of source) {
            if (!isSupportedMarket(tick?.market)) {
                rejected += 1;
                continue;
            }

            const tickMetadata = this.getMetadata(
                tick.market,
            );
            const result = this.getLedger(tick.market).feed(
                tick,
                evidenceIntegrityByMarket.get(tick.market) ?? 'UNKNOWN',
                this.#trustedIngress &&
                    isUnder7MarketEligible(tickMetadata),
            );

            this.updateFreshnessAfterAccepted(
                tick.market,
                result.accepted !== null,
            );

            if (result.accepted) {
                accepted += 1;

                const metadata = this.getMetadata(tick.market);
                this.metadataByMarket.set(tick.market, {
                    ...metadata,
                    pipSize: result.accepted.pipSize,
                });
            }

            if (result.rejected) {
                rejected += 1;
            }

            if (result.trigger) {
                triggers += 1;
                this.recordTrigger(
                    result.trigger,
                    tick.market,
                );
            }
        }

        const ordering = this.resolveAggregateOrdering(
            source,
            grouped,
        );

        this.emit();

        return {
            accepted,
            rejected,
            triggers,
            ordering,
        };
    }

    subscribe(listener: Under7ShadowListener): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    getState(): Under7ShadowScannerState {
        return this.state;
    }

    async reset(): Promise<Under7LifecycleResetResult> {
        /*
         * A reset is evidence-wide: every market ledger and its
         * history-ordering state is cleared. Focus is retained, and the
         * instrument pip size is retained as configuration, not tick
         * evidence.
         */
        const durable = await this.#lifecycle.invalidateAllMarkets(
            'SCANNER_RESET',
        );
        if (!durable) {
            this.quarantineAllMarkets();
            this.emit();
            return {
                durable: false,
                generation: this.generation,
                error: 'Under7 scanner reset invalidation was not durable.',
            };
        }
        for (const market of UNDER7_SUPPORTED_MARKETS) {
            this.clearMarketEvidenceState(market);
        }

        this.emit();
        return {
            durable: true,
            generation: this.generation,
            error: null,
        };
    }

    private recordTrigger(
        trigger: Under7Trigger | null,
        market: string,
    ): void {
        if (!trigger) {
            return;
        }

        const observedTrigger =
            this.#trustedIngress &&
                this.freshnessByMarket.get(market) === 'FRESH'
                ? trigger
                : {
                    ...trigger,
                    eligibilityVerified: false,
                    evidenceValid: false,
                };
        const lifecycleEvidence =
            snapshotTrigger(observedTrigger);

        const ledger = this.getLedger(market);
        if (!this.recordStore) {
            ledger.replaceLastTrigger(observedTrigger);
            this.#lifecycle.recordScannerTrigger(
                lifecycleEvidence,
                market,
                this.freshnessByMarket.get(market) ??
                    'RECOVERING',
                this.generation,
                'UNAVAILABLE',
            );
            return;
        }

        const metadata = this.getMetadata(market);
        const persisted = this.recordStore.appendWithPersistence?.(
            observedTrigger,
            metadata,
        );
        const appendResult = persisted?.result ?? this.recordStore.append(
            observedTrigger,
            metadata,
        );

        if (appendResult.outcome === 'CONFLICT') {
            ledger.replaceLastTrigger(
                under7TriggerFromRecord(appendResult.record),
            );
        } else {
            ledger.replaceLastTrigger(observedTrigger);
        }

        this.#lifecycle.recordScannerTrigger(
            lifecycleEvidence,
            market,
            this.freshnessByMarket.get(market) ??
                'RECOVERING',
            this.generation,
            persisted?.persisted ?? (
                appendResult.persisted
                    ? 'PERSISTED'
                    : 'FAILED'
            ),
        );
    }

    private resetMarketLedger(market: string): void {
        const metadata = this.getMetadata(market);

        this.ledgers.set(
            market,
            new Under7TickLedger(
                market,
                metadata.pipSize,
            ),
        );
        this.historyOrderingByMarket.set(
            market,
            'UNKNOWN',
        );
    }

    private clearMarketEvidenceState(market: string): void {
        this.resetMarketLedger(market);
        this.freshnessByMarket.set(market, 'RECOVERING');
        this.freshnessReasonByMarket.set(
            market,
            'SUBSCRIPTION_REPLACED',
        );
    }

    private quarantineMarket(market: string): void {
        this.clearMarketEvidenceState(market);
    }

    private quarantineAllMarkets(): void {
        for (const market of UNDER7_SUPPORTED_MARKETS) {
            this.quarantineMarket(market);
        }
    }

    private updateFreshnessAfterAccepted(
        market: string,
        accepted: boolean,
    ): void {
        if (!accepted) return;

        const freshness =
            this.freshnessByMarket.get(market);

        if (freshness === 'STALE') {
            this.freshnessByMarket.set(
                market,
                'RECOVERING',
            );
            this.freshnessReasonByMarket.set(
                market,
                'RECONNECTED',
            );
        }

        const ledger = this.getLedger(market);

        if (
            ledger.hasCompleteValidEvidenceWindow()
        ) {
            this.freshnessByMarket.set(
                market,
                'FRESH',
            );
            this.freshnessReasonByMarket.set(
                market,
                'RECOVERY_WINDOW_COMPLETE',
            );
        }
    }

    private getLedger(market: string): Under7TickLedger {
        const ledger = this.ledgers.get(market);

        if (!ledger) {
            throw new Error(
                `Under7 ledger is not initialized for ${market}`,
            );
        }

        return ledger;
    }

    private getMetadata(market: string): Under7MarketMetadata {
        const metadata = this.metadataByMarket.get(market);

        if (!metadata) {
            throw new Error(
                `Under7 metadata is not initialized for ${market}`,
            );
        }

        return metadata;
    }

    private createUnsupportedMarketResult(
        raw: Under7RawTick,
    ): Under7TickFeedResult {
        const rejected: Under7RejectedTick = {
            market:
                typeof raw?.market === 'string'
                    ? raw.market
                    : '',
            quote:
                typeof raw?.quote === 'string'
                    ? raw.quote
                    : '',
            epoch:
                typeof raw?.epoch === 'number'
                    ? raw.epoch
                    : Number.NaN,
            reason: 'UNSUPPORTED_MARKET',
        };

        return {
            accepted: null,
            rejected,
            trigger: null,
            suppressedTrigger: false,
        };
    }

    private createGenerationInvalidationResult(
        raw: Under7RawTick,
    ): Under7TickFeedResult {
        const rejected: Under7RejectedTick = {
            market:
                typeof raw?.market === 'string'
                    ? raw.market
                    : '',
            quote:
                typeof raw?.quote === 'string'
                    ? raw.quote
                    : '',
            epoch:
                typeof raw?.epoch === 'number'
                    ? raw.epoch
                    : Number.NaN,
            reason: 'GENERATION_INVALIDATION_PENDING',
        };

        return {
            accepted: null,
            rejected,
            trigger: null,
            suppressedTrigger: false,
        };
    }

    private resolveHistoryOrdering(
        source: readonly Under7RawTick[],
    ): Under7HistoryOrdering {
        if (source.length === 0) {
            return 'UNKNOWN';
        }

        let previousEpoch: number | null = null;
        let sawInvalidEpoch = false;

        for (const tick of source) {
            const epoch = tick?.epoch;

            if (
                typeof epoch !== 'number' ||
                !Number.isInteger(epoch) ||
                epoch < 0
            ) {
                sawInvalidEpoch = true;
                continue;
            }

            if (
                previousEpoch !== null &&
                epoch < previousEpoch
            ) {
                return 'OUT_OF_ORDER';
            }

            previousEpoch = epoch;
        }

        return sawInvalidEpoch ? 'UNKNOWN' : 'VALID';
    }

    private resolveAggregateOrdering(
        source: readonly Under7RawTick[],
        grouped: Map<string, Under7RawTick[]>,
    ): Under7HistoryOrdering {
        if (source.length === 0 || grouped.size === 0) {
            return 'UNKNOWN';
        }

        const orderings = Array.from(grouped.keys()).map(
            market =>
                this.historyOrderingByMarket.get(market) ??
                'UNKNOWN',
        );

        if (orderings.includes('OUT_OF_ORDER')) {
            return 'OUT_OF_ORDER';
        }

        if (
            orderings.includes('UNKNOWN') ||
            grouped.size === 0
        ) {
            return 'UNKNOWN';
        }

        return 'VALID';
    }

    private buildMetadata(
        market: string,
        input?: Under7MarketMetadataInput,
    ): Under7MarketMetadata {
        return resolveUnder7MarketMetadata({
            symbol: market,
            name: input?.name ?? null,
            market: input?.market ?? null,
            pipSize: input?.pipSize ?? null,
            exchangeOpen: input?.exchangeOpen ?? null,
            tradingSuspended:
                input?.tradingSuspended ?? null,
            contractSupported:
                input?.contractSupported ?? null,
        });
    }

    private emit(): void {
        this.state = this.buildState();

        for (const listener of this.listeners) {
            listener(this.state);
        }
    }

    private buildMarketState(
        market: SupportedMarket,
    ): Under7ShadowMarketState {
        const ledger = this.getLedger(market);
        const metadata = this.getMetadata(market);
        const freshness =
            this.freshnessByMarket.get(market) ??
            'RECOVERING';

        const acceptedTicks = ledger.getAcceptedCount();
        const retainedTicks =
            ledger.getAcceptedTicks().length;
        const rejectedTicks = ledger.getRejectedCount();
        const pipSize = ledger.getPipSize();
        const lastAcceptedEpoch = ledger.getLastAcceptedEpoch();
        const lastTrigger = ledger.getLastTrigger();

        const triggeredAtLatestTick =
            lastTrigger !== null &&
            lastAcceptedEpoch !== null &&
            lastTrigger.detectedAtEpoch === lastAcceptedEpoch;

        const evidenceValidTriggerAtLatestTick =
            triggeredAtLatestTick &&
            lastTrigger?.evidenceValid === true;

        let status: Under7ShadowStatus;

        if (pipSize === null) {
            status = 'UNAVAILABLE';
        } else if (
            retainedTicks < UNDER7_MIN_ACCEPTED_TICKS
        ) {
            status = 'INSUFFICIENT_EVIDENCE';
        } else if (evidenceValidTriggerAtLatestTick) {
            status = 'TRIGGERED';
        } else if (triggeredAtLatestTick) {
            /*
             * The trigger was observed, but its ordering, continuity or
             * completeness cannot support evidence validity.
             */
            status = 'TRIGGER_OBSERVED_UNVALIDATED';
        } else {
            status = 'WAIT';
        }

        const marketMetadata = {
            ...metadata,
            pipSize,
        };

        const pendingEvidence =
            getUnder7MarketPendingEvidence(marketMetadata);

        const blockingReasons =
            getUnder7MarketBlockingReasons(marketMetadata);

        const notes = createUnder7ShadowNotes(pendingEvidence);

        const historyOrdering =
            this.historyOrderingByMarket.get(market) ??
            'UNKNOWN';

        const orderingNote =
            createUnder7HistoryOrderingNote(historyOrdering);

        if (orderingNote !== null) {
            notes.splice(1, 0, orderingNote);
        }

        const diagnostics = buildUnder7ShadowDiagnostics({
            pipSizeSource: ledger.getPipSizeSource(),
            historyOrdering,
            acceptedTicks,
            rejectedTicks,
            suppressedTriggerCount:
                ledger.getSuppressedTriggerCount(),
            lastRejection: ledger.getLastRejection(),
            windows: ledger.buildWindows(),
            notes,
            triggerRecords:
                this.recordStore?.getSummary(),
        });

        return {
            market: marketMetadata,
            metadataGeneration:
                this.metadataGenerationByMarket.get(
                    market,
                ) ?? 0,
            freshness,
            freshnessReason:
                this.freshnessReasonByMarket.get(
                    market,
                ) ?? 'INITIAL_EVIDENCE',
            status,
            blockingReasons,
            acceptedTicks,
            rejectedTicks,
            lastAcceptedEpoch,
            cooldownTicksRemaining:
                ledger.getCooldownTicksRemaining(),
            lastTrigger,
            triggerCount: ledger.getTriggerCount(),
            triggeredAtLatestTick,
            evidenceValidTriggerAtLatestTick,
            diagnostics,
        };
    }

    private buildState(): Under7ShadowScannerState {
        const markets = UNDER7_SUPPORTED_MARKETS.map(
            market => this.buildMarketState(market),
        );

        const focus =
            markets.find(
                market => market.market.symbol === this.focusMarket,
            ) ?? null;

        return {
            focusMarket: this.focusMarket,
            generation: this.generation,
            markets,
            focus,
        };
    }
}
