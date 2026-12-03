export const DOCUMENT_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED',
] as const;

export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const DOCUMENT_ACTIONS = [
  'SUBMIT',
  'APPROVE',
  'REJECT',
  'POST',
  'REVERSE',
] as const;

export type DocumentAction = (typeof DOCUMENT_ACTIONS)[number];

export const ALLOWED_STATUS_TRANSITIONS: Record<
  DocumentStatus,
  readonly DocumentStatus[]
> = {
  DRAFT: ['PENDING_APPROVAL', 'APPROVED'],
  PENDING_APPROVAL: ['APPROVED', 'DRAFT'],
  APPROVED: ['POSTED'],
  POSTED: ['REVERSED'],
  REVERSED: [],
};

export class InvalidDocumentTransitionError extends Error {
  public readonly from: DocumentStatus;
  public readonly to: DocumentStatus;

  constructor(from: DocumentStatus, to: DocumentStatus, message?: string) {
    super(
      message ??
        `Invalid document status transition from '${from}' to '${to}'`,
    );
    this.name = 'InvalidDocumentTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function canTransition(
  from: DocumentStatus,
  to: DocumentStatus,
): boolean {
  const allowed = ALLOWED_STATUS_TRANSITIONS[from];
  return allowed.includes(to);
}

export function assertValidTransition(
  from: DocumentStatus,
  to: DocumentStatus,
): void {
  if (!canTransition(from, to)) {
    throw new InvalidDocumentTransitionError(from, to);
  }
}

export interface ResolveActionOptions {
  requiresApproval?: boolean;
}

export function resolveActionTargetStatus(
  from: DocumentStatus,
  action: DocumentAction,
  options?: ResolveActionOptions,
): DocumentStatus {
  const requiresApproval = options?.requiresApproval ?? true;

  let target: DocumentStatus;
  switch (action) {
    case 'SUBMIT':
      target = requiresApproval ? 'PENDING_APPROVAL' : 'APPROVED';
      break;
    case 'APPROVE':
      target = 'APPROVED';
      break;
    case 'REJECT':
      target = 'DRAFT';
      break;
    case 'POST':
      target = 'POSTED';
      break;
    case 'REVERSE':
      target = 'REVERSED';
      break;
  }

  assertValidTransition(from, target);
  return target;
}
