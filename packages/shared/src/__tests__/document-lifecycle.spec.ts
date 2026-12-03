import { describe, expect, it } from 'vitest';
import {
  InvalidDocumentTransitionError,
  assertValidTransition,
  canTransition,
  resolveActionTargetStatus,
} from '../document-lifecycle';

describe('@erp/shared document lifecycle', () => {
  it('permits valid lifecycle transitions', () => {
    expect(canTransition('DRAFT', 'PENDING_APPROVAL')).toBe(true);
    expect(canTransition('DRAFT', 'APPROVED')).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'APPROVED')).toBe(true);
    expect(canTransition('PENDING_APPROVAL', 'DRAFT')).toBe(true);
    expect(canTransition('APPROVED', 'POSTED')).toBe(true);
    expect(canTransition('POSTED', 'REVERSED')).toBe(true);
    expect(() => assertValidTransition('APPROVED', 'POSTED')).not.toThrow();
  });

  it('rejects illegal transitions and terminal REVERSED mutations', () => {
    expect(canTransition('DRAFT', 'POSTED')).toBe(false);
    expect(canTransition('POSTED', 'DRAFT')).toBe(false);
    expect(canTransition('REVERSED', 'POSTED')).toBe(false);
    expect(canTransition('REVERSED', 'DRAFT')).toBe(false);

    expect(() => assertValidTransition('DRAFT', 'POSTED')).toThrow(
      InvalidDocumentTransitionError,
    );
    expect(() => assertValidTransition('REVERSED', 'APPROVED')).toThrow(
      InvalidDocumentTransitionError,
    );
  });

  it('resolves action target status with and without approval requirement', () => {
    expect(
      resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: true }),
    ).toBe('PENDING_APPROVAL');
    expect(
      resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: false }),
    ).toBe('APPROVED');
    expect(resolveActionTargetStatus('PENDING_APPROVAL', 'APPROVE')).toBe(
      'APPROVED',
    );
    expect(resolveActionTargetStatus('PENDING_APPROVAL', 'REJECT')).toBe(
      'DRAFT',
    );
    expect(resolveActionTargetStatus('APPROVED', 'POST')).toBe('POSTED');
    expect(resolveActionTargetStatus('POSTED', 'REVERSE')).toBe('REVERSED');
    expect(() => resolveActionTargetStatus('DRAFT', 'POST')).toThrow(
      InvalidDocumentTransitionError,
    );
  });
});
