import {
    Under7CorrectionRequest,
    validateUnder7CorrectionPayload,
} from './under7-authorization';

export type Under7CorrectionStatus =
    | 'INVALID_REQUEST'
    | 'AUTHORIZATION_UNAVAILABLE'
    | 'CORRECTION_UNAVAILABLE';

export interface Under7CorrectionResult {
    status: Under7CorrectionStatus;
    triggerId: string;
    message: string;
    revisionCreated: false;
}

export class Under7CorrectionService {

    async requestCorrection(
        request: Under7CorrectionRequest,
    ): Promise<Under7CorrectionResult> {
        const issues = validateUnder7CorrectionPayload(
            request?.payload,
        );
        const triggerId =
            typeof request?.payload?.triggerId === 'string'
                ? request.payload.triggerId
                : '';

        if (issues.length > 0) {
            return {
                status: 'INVALID_REQUEST',
                triggerId,
                message: issues.join(', '),
                revisionCreated: false,
            };
        }

        return {
            status: 'AUTHORIZATION_UNAVAILABLE',
            triggerId,
            message:
                'No trusted dual-authentication boundary is configured; correction writer remains blocked.',
            revisionCreated: false,
        };
    }
}

export const requestUnder7Correction = async (
    request: Under7CorrectionRequest,
): Promise<Under7CorrectionResult> =>
    new Under7CorrectionService().requestCorrection(
        request,
    );
