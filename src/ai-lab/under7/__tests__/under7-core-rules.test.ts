import { Under7CorrectionService } from '../under7-correction-service';
import {
    isUnder7MarketEligible,
    resolveUnder7MarketMetadata,
} from '../under7-market';
import {
    buildUnder7ShadowDiagnostics,
    UNDER7_PENDING_DECISIONS,
    UNDER7_UNAVAILABLE_RULES,
} from '../under7-shadow';
import { Under7ShadowScanner } from '../under7-scanner';
import { validateUnder7EvaluationReadiness } from '../under7-statistics';
import { Under7TickLedger } from '../under7-ticks';
import {
    UNDER7_BARRIER,
    UNDER7_MIN_ACCEPTED_TICKS,
    UNDER7_QUALIFICATION_TICKS,
    UNDER7_SUPPORTED_MARKETS,
    UNDER7_TRIGGER_RUN,
} from '../under7-types';

const createLedger = () =>
    new Under7TickLedger('1HZ75V', 2);

const feed = (
    ledger: Under7TickLedger,
    epoch: number,
    digit: number,
    sequenceId?: number,
) =>
    ledger.feed(
        {
            market: '1HZ75V',
            quote: `100.${String(digit).padStart(2, '0')}`,
            epoch,
            pipSize: 2,
            sequenceId,
        },
        'LIVE_ORDERED',
        true,
    );

describe('Under7 immutable observation rules', () => {
    it('keeps the approved contract boundary, 13 markets, focus market, and qualification sizes', () => {
        expect(UNDER7_BARRIER).toBe(7);
        expect(UNDER7_SUPPORTED_MARKETS).toEqual([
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
        ]);
        expect(UNDER7_QUALIFICATION_TICKS).toBe(1000);
        expect(UNDER7_TRIGGER_RUN).toBe(3);
        expect(UNDER7_MIN_ACCEPTED_TICKS).toBe(1003);
    });

    it('requires fresh authoritative metadata for eligibility', () => {
        const unknown = resolveUnder7MarketMetadata({
            symbol: '1HZ75V',
        });
        const eligible = resolveUnder7MarketMetadata({
            symbol: '1HZ75V',
            pipSize: 2,
            exchangeOpen: true,
            tradingSuspended: false,
            contractSupported: true,
        });

        expect(isUnder7MarketEligible(unknown)).toBe(false);
        expect(isUnder7MarketEligible(eligible)).toBe(true);
        expect(
            isUnder7MarketEligible({
                ...eligible,
                exchangeOpen: null,
            }),
        ).toBe(false);
    });

    it('keeps missing D8 sequence evidence unvalidated even after 1000 qualification ticks and a three-tick trigger', () => {
        const ledger = createLedger();

        for (let epoch = 1; epoch <= UNDER7_QUALIFICATION_TICKS; epoch += 1) {
            feed(ledger, epoch, 2);
        }

        feed(ledger, 1001, 7);
        feed(ledger, 1002, 8);
        const result = feed(ledger, 1003, 9);

        expect(result.trigger).not.toBeNull();
        expect(result.trigger?.qualificationDigits).toHaveLength(1000);
        expect(result.trigger?.qualificationComplete).toBe(true);
        expect(result.trigger?.evidenceContinuity).toBe('UNKNOWN');
        expect(result.trigger?.evidenceValid).toBe(false);
    });

    it('records every overlapping trigger with canonical identity and restarts the three-tick cooldown', () => {
        const ledger = createLedger();

        for (let epoch = 1; epoch <= UNDER7_QUALIFICATION_TICKS; epoch += 1) {
            feed(ledger, epoch, 2, epoch);
        }

        const triggers = [
            feed(ledger, 1001, 7, 1001).trigger,
            feed(ledger, 1002, 8, 1002).trigger,
            feed(ledger, 1003, 9, 1003).trigger,
            feed(ledger, 1004, 7, 1004).trigger,
            feed(ledger, 1005, 8, 1005).trigger,
        ].filter((trigger): trigger is NonNullable<typeof trigger> =>
            trigger !== null,
        );

        expect(triggers).toHaveLength(3);
        expect(triggers.map(trigger => trigger.id)).toEqual([
            'under7|1HZ75V|1001|1002|1003',
            'under7|1HZ75V|1002|1003|1004',
            'under7|1HZ75V|1003|1004|1005',
        ]);
        expect(triggers.map(trigger => trigger.occurredDuringCooldown)).toEqual([
            false,
            true,
            true,
        ]);
        expect(triggers.every(trigger => trigger.evidenceValid)).toBe(true);
        expect(ledger.getCooldownTicksRemaining()).toBe(3);
    });

    it('blocks correction writes without trusted dual authorization', async () => {
        const result = await new Under7CorrectionService().requestCorrection({
            payload: {
                triggerId: 'under7|1HZ75V|1|2|3',
                originalRevision: 1,
                fieldPath: 'evidenceValid',
                originalValue: false,
                correctedValue: true,
                reason: 'Test request only',
                supportingEvidenceRefs: ['fixture'],
                payloadDigest: 'fixture-digest',
            },
        });

        expect(result.status).toBe('AUTHORIZATION_UNAVAILABLE');
        expect(result.revisionCreated).toBe(false);
    });

    it('keeps D6 readiness blocked and all statistical acceptance thresholds unresolved', () => {
        const readiness = validateUnder7EvaluationReadiness([]);

        expect(readiness.ready).toBe(false);
        expect(readiness.issues).toContain(
            'EVALUATION_STAGE_UNAVAILABLE:HISTORICAL_DEVELOPMENT',
        );
        expect(readiness.issues).toContain(
            'EVALUATION_STAGE_UNAVAILABLE:OUT_OF_SAMPLE',
        );
        expect(readiness.issues).toContain(
            'EVALUATION_STAGE_UNAVAILABLE:FORWARD_OBSERVATION',
        );
        expect(readiness.statisticalThresholds).toEqual({
            alpha: 'UNRESOLVED',
            power: 'UNRESOLVED',
            effectSize: 'UNRESOLVED',
            minimumSampleSize: 'UNRESOLVED',
            multipleComparison: 'UNRESOLVED',
        });
    });

    it('keeps the active diagnostics non-executable and does not advertise clustering as a gate', () => {
        const emptyWindow = {
            size: 0,
            available: false,
            tickCount: 0,
            successCount: null,
            highCount: null,
            successShare: null,
            highShare: null,
        };
        const diagnostics = buildUnder7ShadowDiagnostics({
            pipSizeSource: 'UNKNOWN',
            historyOrdering: 'UNKNOWN',
            acceptedTicks: 0,
            rejectedTicks: 0,
            suppressedTriggerCount: 0,
            lastRejection: null,
            windows: {
                main: emptyWindow,
                secondary: emptyWindow,
                observation: emptyWindow,
                diagnostic: emptyWindow,
            },
        });

        expect(diagnostics.executable).toBe(false);
        expect(diagnostics.brokerActions).toBe('NONE');
        expect(diagnostics.thresholdsApproved).toBe(false);
        expect(diagnostics).not.toHaveProperty('clustering');
        expect(UNDER7_UNAVAILABLE_RULES).toEqual(['W2', 'W3']);
        expect(diagnostics.unavailableRules).toEqual(['W2', 'W3']);
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'OWNER DECISION: W2 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
        );
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'OWNER DECISION: W3 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
        );
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'W4 measurement methodology is approved in principle only; passive observation and data collection require separate authorization, no timeout is approved, and every market remains stale until representative per-market evidence and an individual timeout approval exist.',
        );
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'D3 server-side trusted-identity and independent dual-authorization architecture is approved in principle only; no identity provider or external service is authorized, and correction writing remains blocked.',
        );
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'D6 separate contract-performance and trigger-frequency evaluation tracks plus a versioned preregistered methodology with historical-development, untouched out-of-sample, and prospective stages are approved; alpha, power, effect size, sample size, multiplicity, and profitability or significance claims remain unapproved, and forward observation requires separate authorization.',
        );
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'OWNER DECISION: D8 tick continuity remains UNKNOWN; epochs, arrival order, local tick or subscription IDs, deduplication keys, and generic extension fields cannot establish continuity. Reconsider only with authoritative provider documentation or written confirmation of sequence ordering, scope, duplicate, gap, reset, and reconnection semantics.',
        );
        expect(UNDER7_PENDING_DECISIONS).toContain(
            'OWNER DECISION: D10 clustering remains disabled and must not be wired into the active path. Any proposal requires a defined algorithm/features, validation, ownership, lifetime/versioning, cluster identity, stability and acceptance criteria, and independent out-of-sample and prospective validation.',
        );
        expect(diagnostics.pendingDecisions).toEqual(
            expect.arrayContaining([
                'OWNER DECISION: W2 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
                'OWNER DECISION: W3 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
            ]),
        );

        const activeDiagnostics = new Under7ShadowScanner({
            focusMarket: '1HZ75V',
        }).getState().focus?.diagnostics;
        expect(activeDiagnostics?.unavailableRules).toEqual(['W2', 'W3']);
        expect(activeDiagnostics?.pendingDecisions).toEqual(
            expect.arrayContaining([
                'OWNER DECISION: W2 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
                'OWNER DECISION: W3 remains UNAVAILABLE; no semantics, implementation, or activation until a complete definition and acceptance examples are separately supplied and approved.',
            ]),
        );
    });
});
