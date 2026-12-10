import { normalizeUnder7Digit } from './under7-digit';
import { isValidUnder7PipSize } from './under7-market';
import {
    UNDER7_BARRIER,
    UNDER7_DIAGNOSTIC_WINDOW,
    UNDER7_MIN_ACCEPTED_TICKS,
    UNDER7_OBSERVATION_WINDOW,
    UNDER7_QUALIFICATION_TICKS,
    UNDER7_SECONDARY_OBSERVATION_WINDOW,
    UNDER7_TRIGGER_RUN,
    Under7AcceptedTick,
    Under7ContinuityEvidence,
    Under7RawTick,
    Under7RejectedTick,
    Under7TickContinuity,
    Under7TickRejectionReason,
    Under7TickEvidenceIntegrity,
    Under7Trigger,
    Under7WindowSnapshot,
} from './under7-types';

/*
 * Evidence is only valid when ordering is known-ordered. UNKNOWN and
 * OUT_OF_ORDER evidence can never validate a trigger.
 */
export const isUnder7EvidenceIntegrityValid = (
    integrity: Under7TickEvidenceIntegrity,
): boolean =>
    integrity === 'LIVE_ORDERED' ||
    integrity === 'HISTORY_ORDERED';

/*
 * Derive continuity from accepted epoch spacing. A gap is reported as
 * DISCONTINUOUS; irregular spacing is UNKNOWN. The helper never sorts,
 * repairs or fabricates a tick.
 */
export function resolveUnder7TickContinuity(
    ticks: readonly { epoch: number }[],
): Under7TickContinuity {
    if (!Array.isArray(ticks) || ticks.length < 3) {
        return 'UNKNOWN';
    }

    const deltas: number[] = [];

    for (let index = 1; index < ticks.length; index += 1) {
        const delta =
            ticks[index]?.epoch - ticks[index - 1]?.epoch;

        if (
            !Number.isInteger(delta) ||
            delta <= 0
        ) {
            return 'UNKNOWN';
        }

        deltas.push(delta);
    }

    const counts = new Map<number, number>();

    for (const delta of deltas) {
        counts.set(delta, (counts.get(delta) ?? 0) + 1);
    }

    if (counts.size === 1) {
        return 'CONTINUOUS';
    }

    let modalDelta = 0;
    let modalCount = 0;

    for (const [delta, count] of counts) {
        if (
            count > modalCount ||
            (count === modalCount && delta < modalDelta)
        ) {
            modalDelta = delta;
            modalCount = count;
        }
    }

    /*
     * A repeated modal cadence must also cover at least four of every
     * five intervals. This is a structural evidence guard, not a market
     * probability: with competing cadences the spacing is irregular, so
     * the result stays UNKNOWN instead of being guessed as gaps.
     */
    const share = modalCount / deltas.length;

    if (modalCount < 2 || share < 0.8) {
        return 'UNKNOWN';
    }

    let sawGap = false;

    for (const delta of deltas) {
        if (delta === modalDelta) {
            continue;
        }

        if (delta > modalDelta && delta % modalDelta === 0) {
            sawGap = true;
            continue;
        }

        return 'UNKNOWN';
    }

    return sawGap ? 'DISCONTINUOUS' : 'CONTINUOUS';
}

/*
 * Authoritative continuity requires an external sequence guarantee. A
 * contiguous integer sequence id proves no tick was skipped; a non-unit
 * delta proves a gap and is VERIFIED_DISCONTINUOUS. Anything else (no ids,
 * malformed ids, reversed ids) stays UNKNOWN. Regular epoch spacing alone
 * is never promoted to verified continuity.
 */
export function parseUnder7SequenceId(
    value: unknown,
): number | null {
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value >= 0
            ? value
            : null;
    }

    if (typeof value === 'string' && /^\d+$/.test(value)) {
        const parsed = Number(value);

        return Number.isSafeInteger(parsed) ? parsed : null;
    }

    return null;
}

export function verifyUnder7TickContinuity(
    ticks: readonly { epoch: number }[],
    sequenceIds?: readonly (string | number | null | undefined)[] | null,
): Under7ContinuityEvidence {
    if (
        !Array.isArray(ticks) ||
        ticks.length < 2 ||
        !Array.isArray(sequenceIds) ||
        sequenceIds.length !== ticks.length
    ) {
        return 'UNKNOWN';
    }

    const ids: number[] = [];

    for (const value of sequenceIds) {
        const parsed = parseUnder7SequenceId(value);

        if (parsed === null) {
            return 'UNKNOWN';
        }

        ids.push(parsed);
    }

    let sawGap = false;

    for (let index = 1; index < ids.length; index += 1) {
        const delta = ids[index] - ids[index - 1];

        if (delta <= 0) {
            return 'UNKNOWN';
        }

        if (delta > 1) {
            sawGap = true;
        }
    }

    return sawGap
        ? 'VERIFIED_DISCONTINUOUS'
        : 'VERIFIED_CONTINUOUS';
}

/*
 * The ledger owns accepted-tick identity and ordering for one market. It
 * never fabricates a pip size: a tick is only accepted when an authoritative
 * pip size was supplied by the caller, learned from the feed, or configured
 * from market metadata.
 */

/*
 * Canonical trigger identity: market symbol plus the three ordered epochs.
 * The epoch order is significant and must never be sorted.
 */
export function buildUnder7TriggerId(
    market: string,
    epochs: readonly [number, number, number],
): string {
    return `under7|${market}|${epochs[0]}|${epochs[1]}|${epochs[2]}`;
}

export type Under7PipSizeSource =
    | 'FEED'
    | 'METADATA'
    | 'UNKNOWN';

export interface Under7LedgerWindows {
    main: Under7WindowSnapshot;
    secondary: Under7WindowSnapshot;
    observation: Under7WindowSnapshot;
    diagnostic: Under7WindowSnapshot;
}

export interface Under7TickFeedResult {
    accepted: Under7AcceptedTick | null;
    rejected: Under7RejectedTick | null;
    trigger: Under7Trigger | null;
    suppressedTrigger: boolean;
}

export class Under7TickLedger {
    private readonly market: string;

    private readonly buffer: Under7AcceptedTick[] = [];

    private learnedPipSize: number | null = null;

    private pipSizeSource: Under7PipSizeSource = 'UNKNOWN';

    private acceptedCount = 0;

    private rejectedCount = 0;

    private lastAcceptedEpoch: number | null = null;

    private lastAcceptedQuote: string | null = null;

    private lastAcceptedDigit: number | null = null;

    private highRunEpochs: number[] = [];

    private highRunLength = 0;

    private suppressedTriggerCount = 0;

    private triggerCount = 0;

    private lastTrigger: Under7Trigger | null = null;

    private cooldownTicksRemaining = 0;

    private lastRejection: Under7RejectedTick | null = null;

    constructor(
        market: string,
        initialPipSize?: number | null,
    ) {
        this.market = market;

        if (isValidUnder7PipSize(initialPipSize)) {
            this.learnedPipSize = initialPipSize;
            this.pipSizeSource = 'METADATA';
        }
    }

    getMarket(): string {
        return this.market;
    }

    getPipSize(): number | null {
        return this.learnedPipSize;
    }

    getPipSizeSource(): Under7PipSizeSource {
        return this.pipSizeSource;
    }

    getAcceptedCount(): number {
        return this.acceptedCount;
    }

    getRejectedCount(): number {
        return this.rejectedCount;
    }

    getLastAcceptedEpoch(): number | null {
        return this.lastAcceptedEpoch;
    }

    getLastTrigger(): Under7Trigger | null {
        return this.lastTrigger;
    }

    replaceLastTrigger(trigger: Under7Trigger): void {
        this.lastTrigger = trigger;
    }

    hasCompleteValidEvidenceWindow(): boolean {
        if (this.buffer.length < UNDER7_MIN_ACCEPTED_TICKS) {
            return false;
        }

        const evidenceTicks = this.buffer.slice(
            -UNDER7_MIN_ACCEPTED_TICKS,
        );
        const integrity = evidenceTicks.every(tick =>
            isUnder7EvidenceIntegrityValid(
                tick.evidenceIntegrity,
            ),
        );
        const continuity = verifyUnder7TickContinuity(
            evidenceTicks,
            evidenceTicks.map(tick => tick.sequenceId),
        );

        return (
            integrity &&
            continuity === 'VERIFIED_CONTINUOUS' &&
            resolveUnder7TickContinuity(evidenceTicks) !==
                'DISCONTINUOUS' &&
            evidenceTicks.every(
                tick => tick.eligibilityVerified,
            )
        );
    }

    getCooldownTicksRemaining(): number {
        return this.cooldownTicksRemaining;
    }

    getTriggerCount(): number {
        return this.triggerCount;
    }

    getSuppressedTriggerCount(): number {
        return this.suppressedTriggerCount;
    }

    getLastRejection(): Under7RejectedTick | null {
        return this.lastRejection;
    }

    getAcceptedTicks(): readonly Under7AcceptedTick[] {
        return this.buffer;
    }

    feed(
        raw: Under7RawTick,
        evidenceIntegrity: Under7TickEvidenceIntegrity = 'UNKNOWN',
        eligibilityVerified = false,
    ): Under7TickFeedResult {
        const tickEligibilityVerified = eligibilityVerified === true;

        const rawMarket =
            typeof raw?.market === 'string'
                ? raw.market
                : '';
        const quote =
            typeof raw?.quote === 'string'
                ? raw.quote
                : String(raw?.quote ?? '');
        const epoch = raw?.epoch;

        if (rawMarket !== this.market) {
            return this.reject(
                rawMarket,
                quote,
                epoch,
                'MARKET_MISMATCH',
            );
        }

        if (
            typeof epoch !== 'number' ||
            !Number.isInteger(epoch) ||
            epoch < 0
        ) {
            return this.reject(
                rawMarket,
                quote,
                epoch,
                'INVALID_EPOCH',
            );
        }

        let pipSize = this.learnedPipSize;

        if (isValidUnder7PipSize(raw?.pipSize)) {
            if (this.learnedPipSize === null) {
                this.learnedPipSize = raw.pipSize;
                this.pipSizeSource = 'FEED';
                pipSize = raw.pipSize;
            } else if (
                this.learnedPipSize !== raw.pipSize
            ) {
                return this.reject(
                    rawMarket,
                    quote,
                    epoch,
                    'PIP_SIZE_CONFLICT',
                );
            }
        } else if (pipSize === null) {
            return this.reject(
                rawMarket,
                quote,
                epoch,
                'PIP_SIZE_UNKNOWN',
            );
        }

        const digit = normalizeUnder7Digit(quote, pipSize);

        if (digit === null) {
            return this.reject(
                rawMarket,
                quote,
                epoch,
                'INVALID_QUOTE',
            );
        }

        if (
            !Number.isInteger(digit) ||
            digit < 0 ||
            digit > 9
        ) {
            return this.reject(
                rawMarket,
                quote,
                epoch,
                'INVALID_DIGIT',
            );
        }

        if (this.lastAcceptedEpoch !== null) {
            if (epoch < this.lastAcceptedEpoch) {
                return this.reject(
                    rawMarket,
                    quote,
                    epoch,
                    'OUT_OF_ORDER',
                );
            }

            if (epoch === this.lastAcceptedEpoch) {
                const sameQuote =
                    this.lastAcceptedQuote === quote;
                const sameDigit =
                    this.lastAcceptedDigit === digit;

                return this.reject(
                    rawMarket,
                    quote,
                    epoch,
                    sameQuote && sameDigit
                        ? 'DUPLICATE'
                        : 'TICK_CONFLICT',
                );
            }
        }

        this.acceptedCount += 1;

        /*
         * The triggering tick starts cooldown after it is evaluated. The
         * next three accepted ticks consume the interval, so a trigger on
         * the fourth subsequent tick is outside cooldown. Invalid and
         * rejected deliveries never consume a cooldown tick.
         */
        const occurredDuringCooldown =
            this.cooldownTicksRemaining > 0;
        if (this.cooldownTicksRemaining > 0) {
            this.cooldownTicksRemaining -= 1;
        }

        const currentSequence = parseUnder7SequenceId(
            raw?.sequenceId,
        );

        const accepted: Under7AcceptedTick = {
            market: this.market,
            quote,
            epoch,
            pipSize,
            digit,
            sequence: this.acceptedCount,
            evidenceIntegrity,
            sequenceId: currentSequence,
            eligibilityVerified: tickEligibilityVerified,
        };

        /*
         * An authoritative sequence gap means every earlier buffered tick
         * predates a break. Drop them and restart accumulation from this
         * tick; cumulative accounting and trigger counters are preserved.
         */
        const previousAccepted =
            this.buffer[this.buffer.length - 1] ?? null;
        const previousSequence = parseUnder7SequenceId(
            previousAccepted?.sequenceId,
        );

        if (
            previousSequence !== null &&
            currentSequence !== null &&
            currentSequence - previousSequence > 1
        ) {
            this.buffer.length = 0;
            this.highRunEpochs = [];
            this.highRunLength = 0;
        }

        this.buffer.push(accepted);

        if (this.buffer.length > UNDER7_MIN_ACCEPTED_TICKS) {
            this.buffer.splice(
                0,
                this.buffer.length -
                    UNDER7_MIN_ACCEPTED_TICKS,
            );
        }

        this.lastAcceptedEpoch = epoch;
        this.lastAcceptedQuote = quote;
        this.lastAcceptedDigit = digit;

        let trigger: Under7Trigger | null = null;
        let suppressedTrigger = false;

        if (digit >= UNDER7_BARRIER) {
            this.highRunLength += 1;
            this.highRunEpochs.push(epoch);

            if (
                this.highRunEpochs.length >
                UNDER7_TRIGGER_RUN
            ) {
                this.highRunEpochs.shift();
            }

            /*
             * Overlap policy is RECORD_ALL. Every occurrence of three
             * consecutive high digits is recorded; the run is
             * intentionally not cleared so both overlapping and
             * non-overlapping readings stay observable.
             */
            if (
                this.highRunLength >=
                UNDER7_TRIGGER_RUN
            ) {
                const triggerEpochs =
                    this.highRunEpochs.slice(
                        -UNDER7_TRIGGER_RUN,
                    );

                /*
                 * The evidence window must be present in the buffer. The
                 * cumulative accepted count is not a substitute: a reset
                 * after a sequence gap can leave fewer retained ticks.
                 */
                if (
                    this.buffer.length <
                    UNDER7_MIN_ACCEPTED_TICKS
                ) {
                    this.suppressedTriggerCount += 1;
                    suppressedTrigger = true;
                } else {
                    trigger = this.buildTrigger(
                        triggerEpochs,
                        this.highRunLength,
                        occurredDuringCooldown,
                    );
                    this.cooldownTicksRemaining = 3;
                }
            }
        } else {
            this.highRunEpochs = [];
            this.highRunLength = 0;
        }

        return {
            accepted,
            rejected: null,
            trigger,
            suppressedTrigger,
        };
    }

    buildWindows(): Under7LedgerWindows {
        return {
            main: this.buildWindow(
                UNDER7_QUALIFICATION_TICKS,
            ),
            secondary: this.buildWindow(
                UNDER7_SECONDARY_OBSERVATION_WINDOW,
            ),
            observation: this.buildWindow(
                UNDER7_OBSERVATION_WINDOW,
            ),
            diagnostic: this.buildWindow(
                UNDER7_DIAGNOSTIC_WINDOW,
            ),
        };
    }

    private buildTrigger(
        epochs: readonly number[],
        runLength: number,
        occurredDuringCooldown: boolean,
    ): Under7Trigger {
        const triggerEpochs = epochs.slice(
            -UNDER7_TRIGGER_RUN,
        ) as [number, number, number];
        const triggerTicks = this.buffer.slice(
            -UNDER7_TRIGGER_RUN,
        );
        const qualificationTicks = this.buffer.slice(
            -UNDER7_MIN_ACCEPTED_TICKS,
            -UNDER7_TRIGGER_RUN,
        );
        const qualificationDigits =
            qualificationTicks.map(tick => tick.digit);

        const evidenceTicks = this.buffer.slice(
            -UNDER7_MIN_ACCEPTED_TICKS,
        );

        const evidenceIntegrity: Under7TickEvidenceIntegrity =
            evidenceTicks.some(
                tick => tick.evidenceIntegrity === 'OUT_OF_ORDER',
            )
                ? 'OUT_OF_ORDER'
                : evidenceTicks.some(
                    tick => tick.evidenceIntegrity === 'UNKNOWN',
                )
                    ? 'UNKNOWN'
                    : evidenceTicks.every(
                        tick => tick.evidenceIntegrity === 'LIVE_ORDERED',
                    )
                        ? 'LIVE_ORDERED'
                        : 'HISTORY_ORDERED';

        const continuityHeuristic =
            resolveUnder7TickContinuity(evidenceTicks);

        const evidenceContinuity =
            verifyUnder7TickContinuity(
                evidenceTicks,
                evidenceTicks.map(tick => tick.sequenceId),
            );

        /*
         * Validity is frozen with the trigger. Known ordering, verified
         * authoritative continuity, and verified eligibility on every
         * retained tick are all required. Regular epoch spacing is not
         * continuity proof, so it can never validate a trigger on its
         * own. The heuristic is a veto only: a detected epoch gap still
         * invalidates even when sequence ids look contiguous.
         */
        const evidenceValid =
            isUnder7EvidenceIntegrityValid(
                evidenceIntegrity,
            ) &&
            evidenceContinuity === 'VERIFIED_CONTINUOUS' &&
            continuityHeuristic !== 'DISCONTINUOUS' &&
            evidenceTicks.every(
                tick => tick.eligibilityVerified,
            );

        const trigger: Under7Trigger = {
            /*
             * Canonical identity: market symbol plus the three ordered
             * epochs.
             */
            id: buildUnder7TriggerId(
                this.market,
                triggerEpochs,
            ),
            market: this.market,
            digits: [
                triggerTicks[0].digit,
                triggerTicks[1].digit,
                triggerTicks[2].digit,
            ],
            epochs: triggerEpochs,
            detectedAtEpoch:
                triggerEpochs[UNDER7_TRIGGER_RUN - 1],
            qualificationDigits,
            qualificationComplete:
                qualificationDigits.length ===
                UNDER7_QUALIFICATION_TICKS,
            runLength,
            occurredDuringCooldown,
            evidenceIntegrity,
            evidenceContinuity,
            continuityHeuristic,
            eligibilityVerified: evidenceTicks.every(
                tick => tick.eligibilityVerified,
            ),
            evidenceValid,
            overlapPolicy: 'RECORD_ALL',
            identityStatus: 'CANONICAL',
        };

        this.triggerCount += 1;
        this.lastTrigger = trigger;

        return trigger;
    }

    private buildWindow(
        size: number,
    ): Under7WindowSnapshot {
        const tickCount = this.buffer.length;

        if (tickCount < size) {
            return {
                size,
                available: false,
                tickCount,
                successCount: null,
                highCount: null,
                successShare: null,
                highShare: null,
            };
        }

        const window = this.buffer.slice(-size);
        let highCount = 0;

        for (const tick of window) {
            if (tick.digit >= UNDER7_BARRIER) {
                highCount += 1;
            }
        }

        const successCount = size - highCount;

        return {
            size,
            available: true,
            tickCount: size,
            successCount,
            highCount,
            successShare: successCount / size,
            highShare: highCount / size,
        };
    }

    private reject(
        market: string,
        quote: string,
        epoch: unknown,
        reason: Under7TickRejectionReason,
    ): Under7TickFeedResult {
        this.rejectedCount += 1;

        const rejected: Under7RejectedTick = {
            market,
            quote,
            epoch:
                typeof epoch === 'number'
                    ? epoch
                    : Number.NaN,
            reason,
        };

        this.lastRejection = rejected;

        return {
            accepted: null,
            rejected,
            trigger: null,
            suppressedTrigger: false,
        };
    }
}
