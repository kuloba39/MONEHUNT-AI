import {
    createUnder7EvidenceStore,
    Under7EvidenceStore,
} from './under7-persistence';
import {
    createUnder7ObservationSignature,
    Under7MigrationResult,
    Under7ObserveResult,
    Under7PersistenceCloseOptions,
    Under7PersistenceCloseResult,
    Under7PersistenceDiagnostics,
    Under7PersistenceFlushResult,
    Under7PersistenceRuntime,
} from './under7-persistence-types';
import {
    createUnder7TriggerRecordStore,
    Under7TriggerRecordStoreLike,
} from './under7-trigger-records';
import {
    Under7MarketMetadata,
    Under7Trigger,
    Under7TriggerAppendResult,
    Under7TriggerRecord,
    Under7TriggerRecordSummary,
} from './under7-types';

/*
 * Synchronous trigger-record facade backed by the D10 evidence store.
 *
 * The legacy record store remains the synchronous UI mirror. Every
 * observation is also enqueued into IndexedDB in arrival order, after the
 * one-time legacy migration, so the tick path never awaits storage. A
 * storage failure never drops the observed record or blocks later scans, but
 * it is recorded here so the analyst can observe it.
 */

const DEFAULT_DRAIN_TIMEOUT_MS = 5000;

const errorMessage = (error: unknown): string =>
    error instanceof Error
        ? error.message
        : String(error);

export interface Under7PersistedTriggerRecordStoreOptions {
    legacyStore?: Under7TriggerRecordStoreLike | null;
    evidenceStore?: Under7EvidenceStore;
}

export class Under7PersistedTriggerRecordStore
    implements Under7TriggerRecordStoreLike, Under7PersistenceRuntime
{
    private readonly legacyStore: Under7TriggerRecordStoreLike;

    private readonly evidenceStore: Under7EvidenceStore;

    private ready: Promise<void> | null = null;

    private queue: Promise<void> = Promise.resolve();

    private closed = false;

    private closing = false;

    private closeAttempt: Promise<Under7PersistenceCloseResult> | null =
        null;

    private readonly listeners = new Set<
        (diagnostics: Under7PersistenceDiagnostics) => void
    >();

    private diagnostics: Under7PersistenceDiagnostics = {
        initialization: 'IDLE',
        initializationError: null,
        closed: false,
        enqueued: 0,
        pending: 0,
        persisted: 0,
        duplicates: 0,
        conflicts: 0,
        failed: 0,
        lastObserve: null,
        lastError: null,
        migration: null,
        migrationError: null,
    };

    constructor(
        options: Under7PersistedTriggerRecordStoreOptions = {},
    ) {
        this.legacyStore =
            options.legacyStore ??
            createUnder7TriggerRecordStore();
        this.evidenceStore =
            options.evidenceStore ??
            createUnder7EvidenceStore();

        void this.ensureReady().catch(() => undefined);
    }

    append(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        detectedAt = new Date().toISOString(),
    ): Under7TriggerAppendResult {
        return this.appendWithPersistence(
            trigger,
            metadata,
            detectedAt,
        ).result;
    }

    appendWithPersistence(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        detectedAt = new Date().toISOString(),
    ): {
        result: Under7TriggerAppendResult;
        persisted: Promise<{
            persisted: boolean;
            error: string | null;
        }>;
    } {
        const result = this.legacyStore.append(
            trigger,
            metadata,
            detectedAt,
        );

        if (this.closing || this.closed) {
            this.recordRejected(
                trigger,
                metadata,
                new Error(
                    'Under7 evidence adapter is closed; the observation was not queued.',
                ),
            );

            return {
                result,
                persisted: Promise.resolve({
                    persisted: false,
                    error:
                        'Under7 evidence adapter is closed; the observation was not queued.',
                }),
            };
        }

        this.diagnostics.enqueued += 1;
        this.diagnostics.pending += 1;
        this.emit();

        const operation = this.queue.then(async () => {
            try {
                await this.ensureReady();

                const observation =
                    await this.evidenceStore.observe(
                        trigger,
                        metadata,
                        detectedAt,
                    );

                this.recordObserve(observation);
                return {
                    persisted: observation.persisted,
                    error: observation.persisted
                        ? null
                        : observation.message ??
                            'Under7 trigger record was not durably persisted.',
                };
            } catch (error) {
                this.recordFailure(
                    trigger,
                    metadata,
                    error,
                );
                return {
                    persisted: false,
                    error: errorMessage(error),
                };
            }
        });
        this.queue = operation.then(() => undefined);

        return {
            result,
            persisted: operation,
        };
    }

    getRecords(): readonly Under7TriggerRecord[] {
        return this.legacyStore.getRecords();
    }

    getCanonicalRecords(): readonly Under7TriggerRecord[] {
        return this.legacyStore.getCanonicalRecords();
    }

    getSummary(): Under7TriggerRecordSummary {
        return this.legacyStore.getSummary();
    }

    getPersistenceDiagnostics(): Under7PersistenceDiagnostics {
        return {
            ...this.diagnostics,
            lastObserve: this.diagnostics.lastObserve
                ? { ...this.diagnostics.lastObserve }
                : null,
            migration: this.diagnostics.migration
                ? { ...this.diagnostics.migration }
                : null,
        };
    }

    subscribePersistenceDiagnostics(
        listener: (
            diagnostics: Under7PersistenceDiagnostics,
        ) => void,
    ): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    async flush(): Promise<Under7PersistenceFlushResult> {
        if (this.closed) {
            return this.buildFlushResult('CLOSED');
        }

        await this.ensureReady().catch(() => undefined);
        await this.queue;

        if (this.closed) {
            return this.buildFlushResult('CLOSED');
        }

        if (this.diagnostics.initialization === 'FAILED') {
            return this.buildFlushResult('FAILED');
        }

        return this.buildFlushResult(
            this.diagnostics.failed > 0
                ? 'DEGRADED'
                : 'DURABLE',
        );
    }

    async close(
        options: Under7PersistenceCloseOptions = {},
    ): Promise<Under7PersistenceCloseResult> {
        if (this.closed) {
            return {
                status: 'ALREADY_CLOSED',
                pending: 0,
                error: null,
            };
        }

        if (this.closeAttempt) {
            return this.closeAttempt;
        }

        this.closing = true;

        const previousInitialization =
            this.diagnostics.initialization;
        const drainTimeoutMs =
            options.drainTimeoutMs ??
            DEFAULT_DRAIN_TIMEOUT_MS;

        this.closeAttempt = this.finishClose(
            previousInitialization,
            drainTimeoutMs,
        ).finally(() => {
            if (!this.closed) {
                this.closeAttempt = null;
            }
        });

        return this.closeAttempt;
    }

    private async finishClose(
        previousInitialization: Under7PersistenceDiagnostics['initialization'],
        drainTimeoutMs: number,
    ): Promise<Under7PersistenceCloseResult> {
        const drain = (async () => {
            await this.ensureReady().catch(() => undefined);
            await this.queue;
        })();

        let timedOut = false;

        if (drainTimeoutMs > 0) {
            let timer: ReturnType<typeof setTimeout> | null =
                null;

            const timeout = new Promise<'timeout'>(
                resolve => {
                    timer = setTimeout(
                        () => resolve('timeout'),
                        drainTimeoutMs,
                    );
                },
            );

            const outcome = await Promise.race([
                drain.then(() => 'drained' as const),
                timeout,
            ]);

            if (timer !== null) {
                clearTimeout(timer);
            }

            timedOut = outcome === 'timeout';
        } else {
            await drain;
        }

        if (timedOut) {
            const error =
                `Under7 evidence drain timed out with ` +
                `${this.diagnostics.pending} pending observation(s).`;

            this.closing = false;
            this.diagnostics.initialization =
                previousInitialization;
            this.diagnostics.lastError = error;
            this.emit();

            return {
                status: 'TIMEOUT',
                pending: this.diagnostics.pending,
                error,
            };
        }

        this.diagnostics.initialization = 'CLOSING';
        this.emit();

        try {
            await this.evidenceStore.close();
        } catch (error) {
            const message = errorMessage(error);

            this.closing = false;
            this.diagnostics.initialization =
                previousInitialization;
            this.diagnostics.lastError = message;
            this.emit();

            return {
                status: 'FAILED',
                pending: this.diagnostics.pending,
                error: message,
            };
        }

        this.closed = true;
        this.closing = false;
        this.diagnostics.closed = true;
        this.diagnostics.initialization = 'CLOSED';
        this.emit();

        return {
            status: 'DRAINED',
            pending: this.diagnostics.pending,
            error:
                this.diagnostics.initializationError ??
                this.diagnostics.lastError,
        };
    }

    private ensureReady(): Promise<void> {
        if (!this.ready) {
            this.diagnostics.initialization =
                'INITIALIZING';
            this.emit();

            this.ready = this.initialize()
                .then(() => {
                    this.diagnostics.initialization =
                        'READY';
                    this.emit();
                })
                .catch(error => {
                    this.diagnostics.initialization =
                        'FAILED';
                    this.diagnostics.initializationError =
                        errorMessage(error);
                    this.diagnostics.lastError =
                        this.diagnostics.initializationError;
                    this.emit();
                    throw error;
                });
        }

        return this.ready;
    }

    private async initialize(): Promise<void> {
        /*
         * Snapshot before the first await. Appends made while the database
         * opens are new observations, not legacy records to migrate.
         */
        const legacyRecords = [
            ...this.legacyStore.getCanonicalRecords(),
        ];

        await this.evidenceStore.open();

        let migration: Under7MigrationResult;

        try {
            migration =
                await this.evidenceStore.migrateLegacyRecords(
                    legacyRecords,
                );
        } catch (error) {
            this.diagnostics.migrationError =
                errorMessage(error);
            throw error;
        }

        this.diagnostics.migration = migration;
        await this.evidenceStore.reconcileJournal();
    }

    private recordObserve(
        observation: Under7ObserveResult,
    ): void {
        this.diagnostics.pending = Math.max(
            0,
            this.diagnostics.pending - 1,
        );
        this.diagnostics.lastObserve = observation;

        if (observation.persisted) {
            this.diagnostics.persisted += 1;
        }

        if (observation.status === 'DUPLICATE') {
            this.diagnostics.duplicates += 1;
        } else if (observation.status === 'CONFLICT') {
            this.diagnostics.conflicts += 1;
        }

        if (
            !observation.persisted ||
            observation.status === 'FAILED_CLOSED' ||
            observation.status === 'STORAGE_UNAVAILABLE'
        ) {
            this.diagnostics.failed += 1;
            this.diagnostics.lastError =
                observation.message ??
                'Under7 evidence observation was not persisted.';
        }

        this.emit();
    }

    private recordFailure(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        error: unknown,
    ): void {
        if (this.diagnostics.pending > 0) {
            this.diagnostics.pending -= 1;
        }

        this.recordRejected(trigger, metadata, error);
    }

    private recordRejected(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        error: unknown,
    ): void {
        const message = errorMessage(error);

        this.diagnostics.failed += 1;
        this.diagnostics.lastError = message;
        this.diagnostics.lastObserve = {
            status: 'STORAGE_UNAVAILABLE',
            triggerId: trigger.id,
            observationSignature:
                createUnder7ObservationSignature(
                    trigger,
                    metadata,
                ),
            observationSeq: null,
            revision: null,
            chainState: null,
            persisted: false,
            markerStatus: 'NONE',
            integrityFailure: null,
            message,
        };

        this.emit();
    }

    private buildFlushResult(
        status: Under7PersistenceFlushResult['status'],
    ): Under7PersistenceFlushResult {
        return {
            status,
            pending: this.diagnostics.pending,
            persisted: this.diagnostics.persisted,
            duplicates: this.diagnostics.duplicates,
            conflicts: this.diagnostics.conflicts,
            failed: this.diagnostics.failed,
            error:
                this.diagnostics.initializationError ??
                this.diagnostics.lastError,
        };
    }

    private emit(): void {
        if (this.listeners.size === 0) {
            return;
        }

        const snapshot = this.getPersistenceDiagnostics();

        for (const listener of Array.from(this.listeners)) {
            try {
                listener(snapshot);
            } catch {
                // A diagnostic observer must not disturb persistence.
            }
        }
    }
}

export const createUnder7PersistedTriggerRecordStore = (
    options: Under7PersistedTriggerRecordStoreOptions = {},
): Under7PersistedTriggerRecordStore =>
    new Under7PersistedTriggerRecordStore(options);
