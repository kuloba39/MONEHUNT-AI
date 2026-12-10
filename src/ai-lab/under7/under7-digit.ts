import {
    UNDER7_BARRIER,
    Under7DigitClass,
} from './under7-types';

const MAX_PIP_SIZE = 20;

const MAX_FIXED_INTEGER_DIGITS = 21;

const FIXED_DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

const DECIMAL_STRING_PATTERN =
    /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

const parseExponentMagnitude = (digits: string): number => {
    let magnitude = 0;

    for (const character of digits) {
        magnitude =
            magnitude * 10 + (character.charCodeAt(0) - 48);

        if (magnitude > 1000000) {
            return 1000000;
        }
    }

    return magnitude;
};

const parseExponent = (text: string | undefined): number => {
    if (!text) {
        return 0;
    }

    const negative = text.charAt(0) === '-';
    const magnitude = parseExponentMagnitude(
        text.replace(/^[+-]/, ''),
    );

    return negative ? -magnitude : magnitude;
};

const incrementDigits = (digits: string): string => {
    if (digits === '') {
        return '1';
    }

    const characters = digits.split('');
    let index = characters.length - 1;

    while (index >= 0) {
        if (characters[index] !== '9') {
            characters[index] = String.fromCharCode(
                characters[index].charCodeAt(0) + 1,
            );

            return characters.join('');
        }

        characters[index] = '0';
        index -= 1;
    }

    return `1${characters.join('')}`;
};

// Exact string quotes round half away from zero at pipSize, then the last
// digit of the fixed representation is returned. Numeric inputs keep toFixed().
const normalizeDecimalString = (
    quote: string,
    pipSize: number,
): number | null => {
    const match = DECIMAL_STRING_PATTERN.exec(quote.trim());

    if (!match) {
        return null;
    }

    const integerPart = match[2] ?? '';
    const fractionPart =
        match[2] === undefined ? match[4] ?? '' : match[3] ?? '';
    let digits = integerPart + fractionPart;
    let pointIndex =
        integerPart.length + parseExponent(match[5]);

    let leadingZeroCount = 0;

    while (
        leadingZeroCount < digits.length &&
        digits.charAt(leadingZeroCount) === '0'
    ) {
        leadingZeroCount += 1;
    }

    if (leadingZeroCount === digits.length) {
        return 0;
    }

    digits = digits.slice(leadingZeroCount);
    pointIndex -= leadingZeroCount;

    if (pointIndex > MAX_FIXED_INTEGER_DIGITS) {
        return null;
    }

    if (pointIndex < 0) {
        if (-pointIndex >= pipSize + 1) {
            return 0;
        }

        digits = `${'0'.repeat(-pointIndex)}${digits}`;
        pointIndex = 0;
    }

    if (pointIndex > digits.length) {
        return 0;
    }

    if (pointIndex === digits.length) {
        return pipSize === 0
            ? Number(digits.charAt(digits.length - 1))
            : 0;
    }

    const fractionLength = digits.length - pointIndex;

    if (fractionLength <= pipSize) {
        const paddedFraction = digits
            .slice(pointIndex)
            .padEnd(pipSize, '0');

        return Number(paddedFraction.charAt(pipSize - 1));
    }

    const keptDigits = digits.slice(0, pointIndex + pipSize);
    const firstDiscardedDigit = Number(
        digits.charAt(pointIndex + pipSize),
    );
    const roundedDigits =
        firstDiscardedDigit >= 5
            ? incrementDigits(keptDigits)
            : keptDigits;

    return roundedDigits === ''
        ? 0
        : Number(roundedDigits.charAt(roundedDigits.length - 1));
};

export function normalizeUnder7Digit(
    quote: number | string | null | undefined,
    pipSize: number | null | undefined,
): number | null {
    if (
        typeof pipSize !== 'number' ||
        !Number.isInteger(pipSize) ||
        pipSize < 0 ||
        pipSize > MAX_PIP_SIZE
    ) {
        return null;
    }

    if (typeof quote === 'number') {
        if (!Number.isFinite(quote)) {
            return null;
        }

        const fixed = quote.toFixed(pipSize);

        if (!FIXED_DECIMAL_PATTERN.test(fixed)) {
            return null;
        }

        const digit = Number(fixed.charAt(fixed.length - 1));

        return Number.isInteger(digit) ? digit : null;
    }

    if (typeof quote === 'string' && quote.trim() !== '') {
        return normalizeDecimalString(quote, pipSize);
    }

    return null;
}

export function isUnder7SuccessDigit(
    digit: number | null | undefined,
): boolean {
    return (
        typeof digit === 'number' &&
        Number.isInteger(digit) &&
        digit >= 0 &&
        digit < UNDER7_BARRIER
    );
}

export function isUnder7HighPressureDigit(
    digit: number | null | undefined,
): boolean {
    return (
        typeof digit === 'number' &&
        Number.isInteger(digit) &&
        digit >= UNDER7_BARRIER &&
        digit <= 9
    );
}

export function classifyUnder7Digit(
    digit: number | null | undefined,
): Under7DigitClass {
    if (isUnder7SuccessDigit(digit)) {
        return 'SUCCESS';
    }

    if (isUnder7HighPressureDigit(digit)) {
        return 'HIGH_PRESSURE';
    }

    return 'UNKNOWN';
}
