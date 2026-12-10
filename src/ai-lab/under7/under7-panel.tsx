import {
    Under7FeedDiagnostics,
    Under7ShadowScannerState,
    Under7ShadowStatus,
} from './under7-types';
import type { Under7AccountGuardResult } from './under7-account-guard';
import { UNDER7_PENDING_DECISIONS } from './under7-shadow';
import './under7-panel.scss';

/*
 * Read-only shadow presentation. There are intentionally no actions,
 * dispatchers or bot controls in this component.
 */

export interface Under7PanelProps {
    state: Under7ShadowScannerState | null;
    feedDiagnostics?: Under7FeedDiagnostics | null;
    accountGuard?: Under7AccountGuardResult;
}

const formatStatus = (status: Under7ShadowStatus): string => {
    if (status === 'TRIGGERED') {
        return 'TRIGGER EVIDENCE-VALID';
    }

    if (status === 'TRIGGER_OBSERVED_UNVALIDATED') {
        return 'TRIGGER OBSERVED (UNVALIDATED)';
    }

    return status;
};

const formatShare = (value: number | null): string => {
    if (value === null) {
        return 'unknown';
    }

    return `${(value * 100).toFixed(1)}%`;
};

const formatCount = (value: number | null): string =>
    value === null ? 'unknown' : String(value);

const formatKnownBoolean = (value: boolean | null): string =>
    value === null ? 'UNKNOWN' : value ? 'YES' : 'NO';

const renderReasons = (
    title: string,
    reasons: readonly string[],
) => (
    <section className='under7-panel__section'>
        <h3>{title}</h3>
        {reasons.length === 0 ? (
            <p className='under7-panel__muted'>None observed.</p>
        ) : (
            <ul>
                {reasons.map(reason => (
                    <li key={reason}>{reason}</li>
                ))}
            </ul>
        )}
    </section>
);

const renderPersistenceDiagnostics = (
    feedDiagnostics: Under7FeedDiagnostics | null,
) => {
    if (!feedDiagnostics) {
        return (
            <section className='under7-panel__section'>
                <h3>D10 evidence persistence</h3>
                <p className='under7-panel__muted'>
                    Persistence diagnostics are not available.
                </p>
            </section>
        );
    }

    const persistence = feedDiagnostics.persistence;
    const observe = persistence.lastObserve;
    const migration = persistence.migration;

    return (
        <section className='under7-panel__section'>
            <h3>D10 evidence persistence</h3>
            <dl className='under7-panel__facts'>
                <dt>Initialization</dt>
                <dd>{persistence.initialization}</dd>
                <dt>Initialization error</dt>
                <dd>{persistence.initializationError ?? 'none'}</dd>
                <dt>Closed</dt>
                <dd>{persistence.closed ? 'YES' : 'NO'}</dd>
                <dt>Migration imported</dt>
                <dd>{migration ? migration.imported : 'not run'}</dd>
                <dt>Migration duplicates</dt>
                <dd>
                    {migration ? migration.duplicates : 'not run'}
                </dd>
                <dt>Migration conflicts</dt>
                <dd>
                    {migration ? migration.conflicts : 'not run'}
                </dd>
                <dt>Migration orphans</dt>
                <dd>{migration ? migration.orphans : 'not run'}</dd>
                <dt>Migration failed</dt>
                <dd>{migration ? migration.failed : 'not run'}</dd>
                <dt>Migration error</dt>
                <dd>{persistence.migrationError ?? 'none'}</dd>
                <dt>Enqueued</dt>
                <dd>{persistence.enqueued}</dd>
                <dt>Pending (not durable)</dt>
                <dd>{persistence.pending}</dd>
                <dt>Persisted observations</dt>
                <dd>{persistence.persisted}</dd>
                <dt>Duplicates</dt>
                <dd>{persistence.duplicates}</dd>
                <dt>Conflicts</dt>
                <dd>{persistence.conflicts}</dd>
                <dt>Failed</dt>
                <dd>{persistence.failed}</dd>
                <dt>Last result</dt>
                <dd>{observe ? observe.status : 'none'}</dd>
                <dt>Last trigger</dt>
                <dd>{observe ? observe.triggerId : 'none'}</dd>
                <dt>Last sequence</dt>
                <dd>
                    {observe
                        ? formatCount(observe.observationSeq)
                        : 'none'}
                </dd>
                <dt>Last revision</dt>
                <dd>
                    {observe
                        ? formatCount(observe.revision)
                        : 'none'}
                </dd>
                <dt>Last chain state</dt>
                <dd>{observe?.chainState ?? 'none'}</dd>
                <dt>Last marker status</dt>
                <dd>{observe ? observe.markerStatus : 'none'}</dd>
                <dt>Last integrity failure</dt>
                <dd>{observe?.integrityFailure ?? 'none'}</dd>
                <dt>Last observation message</dt>
                <dd>{observe?.message ?? 'none'}</dd>
                <dt>Last error</dt>
                <dd>{persistence.lastError ?? 'none'}</dd>
            </dl>
        </section>
    );
};

export const Under7Panel = ({
    state,
    feedDiagnostics = null,
    accountGuard = {
        allowed: false,
        reason: 'ACCOUNT_GUARD_UNAVAILABLE',
    },
}: Under7PanelProps) => {
    if (!state || !state.focus) {
        return (
            <div className='under7-panel under7-panel--empty'>
                <p>
                    {accountGuard.allowed
                        ? 'Waiting for shadow tick evidence.'
                        : `Under7 blocked: ${accountGuard.reason}`}
                </p>
                <section className='under7-panel__section'>
                    <h3>Safety and unresolved decisions</h3>
                    <ul>
                        {UNDER7_PENDING_DECISIONS.map(decision => (
                            <li key={decision}>{decision}</li>
                        ))}
                    </ul>
                </section>
                {renderPersistenceDiagnostics(feedDiagnostics)}
            </div>
        );
    }

    const focus = state.focus;
    const { diagnostics, market, lastTrigger } = focus;

    return (
        <div className='under7-panel'>
            <div className='under7-panel__summary'>
                <div>
                    <span className='under7-panel__label'>
                        Focus market
                    </span>
                    <strong>{state.focusMarket}</strong>
                </div>
                <div>
                    <span className='under7-panel__label'>
                        Status
                    </span>
                    <strong
                        className={`under7-panel__status under7-panel__status--${focus.status.toLowerCase()}`}
                    >
                        {formatStatus(focus.status)}
                    </strong>
                </div>
                <div>
                    <span className='under7-panel__label'>
                        Pip size
                    </span>
                    <strong>
                        {market.pipSize === null
                            ? 'unknown'
                            : market.pipSize}{' '}
                        <span className='under7-panel__muted'>
                            ({diagnostics.pipSizeSource})
                        </span>
                    </strong>
                </div>
                <div>
                    <span className='under7-panel__label'>
                        Accepted / rejected
                    </span>
                    <strong>
                        {focus.acceptedTicks} /{' '}
                        {focus.rejectedTicks}
                    </strong>
                </div>
                <div>
                    <span className='under7-panel__label'>
                        History ordering
                    </span>
                    <strong>
                        {diagnostics.historyOrdering}
                    </strong>
                </div>
                <div>
                    <span className='under7-panel__label'>
                        Evidence-valid trigger
                    </span>
                    <strong>
                        {focus.evidenceValidTriggerAtLatestTick
                            ? 'YES'
                            : 'NO'}
                    </strong>
                </div>
            </div>

            <div className='under7-panel__notice'>
                Observation only. No orders, proposals, reserved
                signals or bot actions are produced.
            </div>

            <p className='under7-panel__muted'>
                TRIGGER EVIDENCE-VALID means three consecutive high digits
                were detected with known ordering, authoritative sequence
                continuity and verified eligibility on every retained
                tick. Epoch spacing is only a heuristic and never verifies
                continuity; a detected gap vetoes validity. TRIGGER
                OBSERVED (UNVALIDATED) means a candidate was observed but
                its evidence cannot be validated. Neither is a qualified
                strategy signal or trade instruction.
            </p>

            {renderReasons(
                'Blocking reasons',
                focus.blockingReasons,
            )}

            <section className='under7-panel__section'>
                <h3>All-market observation</h3>
                <p className='under7-panel__muted'>
                    Independent feed evidence for all supported markets.
                    Last accepted epoch is shown as evidence, not as a
                    real-time connection guarantee.
                </p>
                <div className='under7-panel__table-wrap'>
                    <table
                        className='under7-panel__table'
                        aria-label='Under 7 13-market overview'
                    >
                        <thead>
                            <tr>
                                <th>Market</th>
                                <th>Status</th>
                                <th>Freshness</th>
                                <th>Freshness reason</th>
                                <th>Pip size</th>
                                <th>Accepted</th>
                                <th>Rejected</th>
                                <th>History order</th>
                                <th>Last accepted epoch</th>
                                <th>Exchange open</th>
                                <th>Suspended</th>
                                <th>DIGITUNDER support</th>
                            </tr>
                        </thead>
                        <tbody>
                            {state.markets.map(marketState => (
                                <tr key={marketState.market.symbol}>
                                    <td>
                                        <strong>
                                            {marketState.market.symbol}
                                        </strong>
                                        {marketState.market.symbol ===
                                            state.focusMarket && (
                                            <span className='under7-panel__muted'>
                                                {' '}(focus)
                                            </span>
                                        )}
                                    </td>
                                    <td>
                                        <span
                                            className={`under7-panel__status under7-panel__status--${marketState.status.toLowerCase()}`}
                                        >
                                            {formatStatus(marketState.status)}
                                        </span>
                                    </td>
                                    <td>{marketState.freshness}</td>
                                    <td>{marketState.freshnessReason}</td>
                                    <td>
                                        {marketState.market.pipSize === null
                                            ? 'UNKNOWN'
                                            : marketState.market.pipSize}
                                        <span className='under7-panel__muted'>
                                            {' '}(
                                            {marketState.diagnostics.pipSizeSource}
                                            )
                                        </span>
                                    </td>
                                    <td>{marketState.acceptedTicks}</td>
                                    <td>{marketState.rejectedTicks}</td>
                                    <td>
                                        {marketState.diagnostics.historyOrdering}
                                    </td>
                                    <td>
                                        {marketState.lastAcceptedEpoch ?? 'UNKNOWN'}
                                    </td>
                                    <td>
                                        {formatKnownBoolean(
                                            marketState.market.exchangeOpen,
                                        )}
                                    </td>
                                    <td>
                                        {formatKnownBoolean(
                                            marketState.market.tradingSuspended,
                                        )}
                                    </td>
                                    <td>
                                        {formatKnownBoolean(
                                            marketState.market.contractSupported,
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>

            <section className='under7-panel__section'>
                <h3>Rolling windows</h3>
                <table className='under7-panel__table'>
                    <thead>
                        <tr>
                            <th>Window</th>
                            <th>Ticks</th>
                            <th>Success</th>
                            <th>High</th>
                            <th>Success share</th>
                            <th>High share</th>
                        </tr>
                    </thead>
                    <tbody>
                        {(
                            [
                                [
                                    'Qualification',
                                    diagnostics.windows.main,
                                ],
                                [
                                    'Secondary observation',
                                    diagnostics.windows.secondary,
                                ],
                                [
                                    'Observation',
                                    diagnostics.windows
                                        .observation,
                                ],
                                [
                                    'Diagnostic',
                                    diagnostics.windows
                                        .diagnostic,
                                ],
                            ] as const
                        ).map(([name, window]) => (
                            <tr key={name}>
                                <td>
                                    {name} ({window.size})
                                </td>
                                <td>
                                    {window.tickCount}
                                    {window.available
                                        ? ''
                                        : ' (incomplete)'}
                                </td>
                                <td>
                                    {formatCount(
                                        window.successCount,
                                    )}
                                </td>
                                <td>
                                    {formatCount(
                                        window.highCount,
                                    )}
                                </td>
                                <td>
                                    {formatShare(
                                        window.successShare,
                                    )}
                                </td>
                                <td>
                                    {formatShare(
                                        window.highShare,
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>

            <section className='under7-panel__section'>
                <h3>Latest trigger candidate</h3>
                {lastTrigger === null ? (
                    <p className='under7-panel__muted'>
                        No candidate observed.
                    </p>
                ) : (
                    <dl className='under7-panel__facts'>
                        <dt>Epochs</dt>
                        <dd>{lastTrigger.epochs.join(', ')}</dd>
                        <dt>Digits</dt>
                        <dd>{lastTrigger.digits.join(', ')}</dd>
                        <dt>Detected at</dt>
                        <dd>{lastTrigger.detectedAtEpoch}</dd>
                        <dt>Run length</dt>
                        <dd>{lastTrigger.runLength}</dd>
                        <dt>Evidence integrity</dt>
                        <dd>{lastTrigger.evidenceIntegrity}</dd>
                        <dt>Evidence continuity</dt>
                        <dd>{lastTrigger.evidenceContinuity}</dd>
                        <dt>Continuity heuristic</dt>
                        <dd>{lastTrigger.continuityHeuristic}</dd>
                        <dt>Eligibility verified</dt>
                        <dd>
                            {lastTrigger.eligibilityVerified
                                ? 'YES'
                                : 'NO'}
                        </dd>
                        <dt>Evidence valid</dt>
                        <dd>{lastTrigger.evidenceValid ? 'YES' : 'NO'}</dd>
                        <dt>Qualification</dt>
                        <dd>
                            {lastTrigger.qualificationDigits
                                ?.length ?? 0}{' '}
                            digits (
                            {lastTrigger.qualificationComplete
                                ? 'complete'
                                : 'incomplete'}
                            )
                        </dd>
                        <dt>Overlap policy</dt>
                        <dd>{lastTrigger.overlapPolicy}</dd>
                        <dt>Identity status</dt>
                        <dd>{lastTrigger.identityStatus}</dd>
                        <dt>Canonical trigger id</dt>
                        <dd>{lastTrigger.id}</dd>
                    </dl>
                )}
                <p className='under7-panel__muted'>
                    Candidates: {focus.triggerCount} · suppressed:{' '}
                    {diagnostics.suppressedTriggerCount}
                </p>
            </section>

            <section className='under7-panel__section'>
                <h3>Legacy trigger mirror</h3>
                <dl className='under7-panel__facts'>
                    <dt>Records</dt>
                    <dd>{diagnostics.triggerRecords.count}</dd>
                    <dt>Current</dt>
                    <dd>{diagnostics.triggerRecords.current}</dd>
                    <dt>Stale</dt>
                    <dd>{diagnostics.triggerRecords.stale}</dd>
                    <dt>Unknown</dt>
                    <dd>{diagnostics.triggerRecords.unknown}</dd>
                    <dt>Duplicates</dt>
                    <dd>{diagnostics.triggerRecords.duplicates}</dd>
                    <dt>Revisions</dt>
                    <dd>{diagnostics.triggerRecords.revisions}</dd>
                    <dt>Conflicts</dt>
                    <dd>{diagnostics.triggerRecords.conflicts}</dd>
                    <dt>Storage exhausted</dt>
                    <dd>
                        {diagnostics.triggerRecords.storageExhausted}
                    </dd>
                    <dt>Last persistence</dt>
                    <dd>
                        {diagnostics.triggerRecords.lastPersistence}
                    </dd>
                    <dt>Last persistence error</dt>
                    <dd>
                        {diagnostics.triggerRecords
                            .lastPersistenceError ?? 'none'}
                    </dd>
                    <dt>Storage key</dt>
                    <dd>
                        {diagnostics.triggerRecords.storageKey ||
                            'none'}
                    </dd>
                </dl>
            </section>

            {renderPersistenceDiagnostics(feedDiagnostics)}

            <section className='under7-panel__section'>
                <h3>Last rejection</h3>
                {diagnostics.lastRejection === null ? (
                    <p className='under7-panel__muted'>
                        None observed.
                    </p>
                ) : (
                    <p>
                        {diagnostics.lastRejection.reason} at
                        epoch{' '}
                        {diagnostics.lastRejection.epoch}{' '}
                        (quote{' '}
                        {diagnostics.lastRejection.quote})
                    </p>
                )}
            </section>

            {renderReasons(
                'Pending decisions',
                diagnostics.pendingDecisions,
            )}

            <section className='under7-panel__section'>
                <h3>Feed diagnostics</h3>
                {feedDiagnostics === null ? (
                    <p className='under7-panel__muted'>
                        Feed diagnostics are not available.
                    </p>
                ) : (
                    <>
                        <dl className='under7-panel__facts'>
                            <dt>Received</dt>
                            <dd>{feedDiagnostics.received}</dd>
                            <dt>Accepted</dt>
                            <dd>{feedDiagnostics.accepted}</dd>
                            <dt>Rejected</dt>
                            <dd>{feedDiagnostics.rejected}</dd>
                            <dt>Ignored</dt>
                            <dd>{feedDiagnostics.ignored}</dd>
                            <dt>Dropped</dt>
                            <dd>{feedDiagnostics.dropped}</dd>
                            <dt>Deferred</dt>
                            <dd>{feedDiagnostics.deferred}</dd>
                            <dt>Buffered</dt>
                            <dd>{feedDiagnostics.buffered}</dd>
                            <dt>Metadata available</dt>
                            <dd>
                                {feedDiagnostics.metadataAvailable} /{' '}
                                {state.markets.length}
                            </dd>
                            <dt>Metadata missing</dt>
                            <dd>{feedDiagnostics.metadataMissing}</dd>
                            <dt>Metadata pending</dt>
                            <dd>{feedDiagnostics.metadataPending}</dd>
                            <dt>Eligibility available</dt>
                            <dd>{feedDiagnostics.eligibilityAvailable}</dd>
                            <dt>Dedupe keys</dt>
                            <dd>{feedDiagnostics.dedupeKeys}</dd>
                            <dt>Dedupe overflow</dt>
                            <dd>
                                {feedDiagnostics.dedupeOverflow
                                    ? 'YES'
                                    : 'NO'}
                            </dd>
                            <dt>Metadata generation</dt>
                            <dd>{feedDiagnostics.metadataGeneration}</dd>
                            <dt>Invalid freshness markets</dt>
                            <dd>
                                {feedDiagnostics.invalidFreshnessTimeoutMarkets.length ===
                                0
                                    ? 'none'
                                    : feedDiagnostics.invalidFreshnessTimeoutMarkets.join(
                                          ', ',
                                      )}
                            </dd>
                        </dl>
                        {renderReasons(
                            'Drop reasons',
                            Object.entries(
                                feedDiagnostics.dropReasons,
                            ).map(
                                ([reason, count]) =>
                                    `${reason}: ${count}`,
                            ),
                        )}
                        {renderReasons(
                            'Missing metadata markets',
                            feedDiagnostics.metadataMissingMarkets,
                        )}
                    </>
                )}
            </section>

            {renderReasons('Notes', diagnostics.notes)}
        </div>
    );
};

export default Under7Panel;
