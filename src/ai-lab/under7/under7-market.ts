import {
    UNDER7_MAX_PIP_SIZE,
    Under7EligibilityStatus,
    Under7MarketMetadata,
} from './under7-types';

/*
 * Market metadata is observation-only. Missing or malformed inputs stay
 * explicitly unknown instead of being replaced by assumed defaults.
 */

export interface Under7MarketMetadataInput {
    symbol: string;
    name?: string | null;
    market?: string | null;
    pipSize?: number | null;
    exchangeOpen?: boolean | null;
    tradingSuspended?: boolean | null;
    contractSupported?: boolean | null;
}

export function isValidUnder7PipSize(
    value: unknown,
): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= UNDER7_MAX_PIP_SIZE
    );
}

/*
 * The active_symbols feed reports pip as a decimal string (for example
 * "0.001"). Convert it to a pip-size exponent without float arithmetic.
 */
export function resolveUnder7PipSizeFromPip(
    value: unknown,
): number | null {
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value <= 0 || value > 1) {
            return null;
        }

        const text = String(value);

        if (!/^\d+(\.\d+)?$/.test(text)) {
            return null;
        }

        return resolveUnder7PipSizeFromPip(text);
    }

    if (typeof value !== 'string') {
        return null;
    }

    const text = value.trim();

    if (!/^(0?\.\d+|[1-9]\d*)$/.test(text)) {
        return null;
    }

    const fraction = text.includes('.')
        ? text.split('.')[1]
        : '';

    return isValidUnder7PipSize(fraction.length)
        ? fraction.length
        : null;
}

const normalizeOptionalString = (
    value: unknown,
): string | null => {
    if (typeof value !== 'string') {
        return null;
    }

    const trimmed = value.trim();

    return trimmed === '' ? null : trimmed;
};

const normalizeOptionalBoolean = (
    value: unknown,
): boolean | null => {
    if (typeof value === 'boolean') {
        return value;
    }

    if (value === 0 || value === 1) {
        return value === 1;
    }

    return null;
};

export function resolveUnder7MarketMetadata(
    input: Under7MarketMetadataInput,
): Under7MarketMetadata {
    const symbol =
        normalizeOptionalString(input?.symbol) ?? '';

    return {
        symbol,
        name: normalizeOptionalString(input?.name),
        market: normalizeOptionalString(input?.market),
        pipSize: isValidUnder7PipSize(input?.pipSize)
            ? input.pipSize
            : null,
        exchangeOpen: normalizeOptionalBoolean(
            input?.exchangeOpen,
        ),
        tradingSuspended: normalizeOptionalBoolean(
            input?.tradingSuspended,
        ),
        contractSupported: normalizeOptionalBoolean(
            input?.contractSupported,
        ),
    };
}

/*
 * Eligibility fails closed. Unknown open/suspension/contract state is
 * treated as INELIGIBLE rather than being assumed available.
 */
export function isUnder7MarketEligible(
    metadata: Under7MarketMetadata,
): boolean {
    return (
        metadata.symbol.trim() !== '' &&
        metadata.pipSize !== null &&
        metadata.exchangeOpen === true &&
        metadata.tradingSuspended === false &&
        metadata.contractSupported === true
    );
}

export function getUnder7MarketEligibilityStatus(
    metadata: Under7MarketMetadata,
): Under7EligibilityStatus {
    return isUnder7MarketEligible(metadata)
        ? 'ELIGIBLE'
        : 'INELIGIBLE';
}

/*
 * Reasons that make a shadow result non-actionable. Unknown eligibility
 * is itself a blocking reason because it can never produce valid evidence.
 */
export function getUnder7MarketBlockingReasons(
    metadata: Under7MarketMetadata,
): string[] {
    const reasons: string[] = [];

    if (metadata.symbol.trim() === '') {
        reasons.push('MARKET_IDENTITY_UNKNOWN');
    }

    if (metadata.pipSize === null) {
        reasons.push('PIP_SIZE_UNKNOWN');
    }

    if (metadata.exchangeOpen === null) {
        reasons.push('MARKET_OPEN_STATE_UNKNOWN');
    } else if (metadata.exchangeOpen === false) {
        reasons.push('MARKET_CLOSED');
    }

    if (metadata.tradingSuspended === null) {
        reasons.push('SUSPENSION_STATE_UNKNOWN');
    } else if (metadata.tradingSuspended === true) {
        reasons.push('MARKET_SUSPENDED');
    }

    if (metadata.contractSupported === null) {
        reasons.push('CONTRACT_SUPPORT_UNKNOWN');
    } else if (metadata.contractSupported === false) {
        reasons.push('CONTRACT_UNSUPPORTED');
    }

    return reasons;
}

export function getUnder7MarketPendingEvidence(
    metadata: Under7MarketMetadata,
): string[] {
    const pending: string[] = [];

    if (metadata.exchangeOpen === null) {
        pending.push('MARKET_OPEN_STATE_UNKNOWN');
    }

    if (metadata.tradingSuspended === null) {
        pending.push('SUSPENSION_STATE_UNKNOWN');
    }

    if (metadata.contractSupported === null) {
        pending.push('CONTRACT_SUPPORT_UNKNOWN');
    }

    if (metadata.pipSize === null) {
        pending.push('PIP_SIZE_UNKNOWN');
    }

    return pending;
}

export function isUnder7MarketObservable(
    metadata: Under7MarketMetadata,
): boolean {
    return (
        metadata.symbol.trim() !== '' &&
        metadata.pipSize !== null
    );
}
