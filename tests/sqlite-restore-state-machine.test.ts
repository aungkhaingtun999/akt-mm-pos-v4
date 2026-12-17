import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Synthetic-only model of the proposed production restore journal.
 * This file performs no filesystem or database operations and is not imported
 * by server.ts. It validates legal state transitions and conservative recovery
 * classification only.
 */

export const RESTORE_STATES = [
  'IDLE',
  'LOCK_ACQUIRED',
  'CANDIDATE_VALIDATED',
  'LIVE_QUIESCED',
  'SAFETY_BACKUP_CREATED',
  'STAGED_COPY_CREATED',
  'STAGED_COPY_VERIFIED',
  'LIVE_DISPLACED',
  'CANDIDATE_PROMOTED',
  'POST_PROMOTION_VERIFIED',
  'COMMITTED',
  'ROLLBACK_REQUIRED',
  'ROLLED_BACK',
  'RECOVERY_REQUIRED',
] as const;

export type RestoreState = typeof RESTORE_STATES[number];

const transitions: Record<RestoreState, readonly RestoreState[]> = {
  IDLE: ['LOCK_ACQUIRED'],
  LOCK_ACQUIRED: ['CANDIDATE_VALIDATED', 'ROLLED_BACK'],
  CANDIDATE_VALIDATED: ['LIVE_QUIESCED', 'ROLLED_BACK'],
  LIVE_QUIESCED: ['SAFETY_BACKUP_CREATED', 'ROLLED_BACK'],
  SAFETY_BACKUP_CREATED: ['STAGED_COPY_CREATED', 'ROLLED_BACK'],
  STAGED_COPY_CREATED: ['STAGED_COPY_VERIFIED', 'ROLLED_BACK'],
  STAGED_COPY_VERIFIED: ['LIVE_DISPLACED', 'ROLLED_BACK'],
  LIVE_DISPLACED: ['CANDIDATE_PROMOTED', 'ROLLBACK_REQUIRED'],
  CANDIDATE_PROMOTED: ['POST_PROMOTION_VERIFIED', 'ROLLBACK_REQUIRED'],
  POST_PROMOTION_VERIFIED: ['COMMITTED', 'ROLLBACK_REQUIRED'],
  COMMITTED: [],
  ROLLBACK_REQUIRED: ['ROLLED_BACK', 'RECOVERY_REQUIRED'],
  ROLLED_BACK: [],
  RECOVERY_REQUIRED: [],
};

export type RecoveryDisposition =
  | 'SAFE_TO_OPEN'
  | 'ABORT_BEFORE_LIVE_DISPLACEMENT'
  | 'RESTORE_ORIGINAL_BEFORE_OPEN'
  | 'VERIFY_PROMOTION_BEFORE_OPEN'
  | 'ROLLBACK_OR_REQUIRE_OPERATOR'
  | 'BLOCK_WRITES_REQUIRE_OPERATOR';

export function canTransition(from: RestoreState, to: RestoreState): boolean {
  return transitions[from].includes(to);
}

export function transition(from: RestoreState, to: RestoreState): RestoreState {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal restore state transition: ${from} -> ${to}`);
  }
  return to;
}

/**
 * Conservative journal recovery classification. This never performs recovery.
 * A caller must keep normal writes blocked until the disposition is resolved.
 */
export function classifyRecovery(state: RestoreState): RecoveryDisposition {
  switch (state) {
    case 'IDLE':
    case 'COMMITTED':
    case 'ROLLED_BACK':
      return 'SAFE_TO_OPEN';
    case 'LOCK_ACQUIRED':
    case 'CANDIDATE_VALIDATED':
    case 'LIVE_QUIESCED':
    case 'SAFETY_BACKUP_CREATED':
    case 'STAGED_COPY_CREATED':
    case 'STAGED_COPY_VERIFIED':
      return 'ABORT_BEFORE_LIVE_DISPLACEMENT';
    case 'LIVE_DISPLACED':
      return 'RESTORE_ORIGINAL_BEFORE_OPEN';
    case 'CANDIDATE_PROMOTED':
    case 'POST_PROMOTION_VERIFIED':
      return 'VERIFY_PROMOTION_BEFORE_OPEN';
    case 'ROLLBACK_REQUIRED':
      return 'ROLLBACK_OR_REQUIRE_OPERATOR';
    case 'RECOVERY_REQUIRED':
      return 'BLOCK_WRITES_REQUIRE_OPERATOR';
  }
}

test('restore journal accepts only the ordered happy path', () => {
  let state: RestoreState = 'IDLE';
  const happyPath: RestoreState[] = [
    'LOCK_ACQUIRED',
    'CANDIDATE_VALIDATED',
    'LIVE_QUIESCED',
    'SAFETY_BACKUP_CREATED',
    'STAGED_COPY_CREATED',
    'STAGED_COPY_VERIFIED',
    'LIVE_DISPLACED',
    'CANDIDATE_PROMOTED',
    'POST_PROMOTION_VERIFIED',
    'COMMITTED',
  ];

  for (const next of happyPath) state = transition(state, next);
  assert.equal(state, 'COMMITTED');
  assert.equal(classifyRecovery(state), 'SAFE_TO_OPEN');
});

test('journal rejects skipped safety gates and illegal terminal-state changes', () => {
  assert.throws(() => transition('IDLE', 'LIVE_DISPLACED'), /Illegal restore state transition/u);
  assert.throws(() => transition('STAGED_COPY_CREATED', 'LIVE_DISPLACED'), /Illegal restore state transition/u);
  assert.throws(() => transition('COMMITTED', 'LOCK_ACQUIRED'), /Illegal restore state transition/u);
  assert.throws(() => transition('ROLLED_BACK', 'CANDIDATE_PROMOTED'), /Illegal restore state transition/u);
});

test('pre-displacement failures can terminate without changing the live database', () => {
  const beforeDisplacement: RestoreState[] = [
    'LOCK_ACQUIRED',
    'CANDIDATE_VALIDATED',
    'LIVE_QUIESCED',
    'SAFETY_BACKUP_CREATED',
    'STAGED_COPY_CREATED',
    'STAGED_COPY_VERIFIED',
  ];

  for (const state of beforeDisplacement) {
    assert.equal(transition(state, 'ROLLED_BACK'), 'ROLLED_BACK');
    assert.equal(classifyRecovery(state), 'ABORT_BEFORE_LIVE_DISPLACEMENT');
  }
});

test('displaced and promoted states never classify as safe to open', () => {
  assert.equal(classifyRecovery('LIVE_DISPLACED'), 'RESTORE_ORIGINAL_BEFORE_OPEN');
  assert.equal(classifyRecovery('CANDIDATE_PROMOTED'), 'VERIFY_PROMOTION_BEFORE_OPEN');
  assert.equal(classifyRecovery('POST_PROMOTION_VERIFIED'), 'VERIFY_PROMOTION_BEFORE_OPEN');
  assert.notEqual(classifyRecovery('LIVE_DISPLACED'), 'SAFE_TO_OPEN');
  assert.notEqual(classifyRecovery('CANDIDATE_PROMOTED'), 'SAFE_TO_OPEN');
});

test('rollback failure and uncertain recovery always block writes', () => {
  assert.equal(transition('ROLLBACK_REQUIRED', 'RECOVERY_REQUIRED'), 'RECOVERY_REQUIRED');
  assert.equal(classifyRecovery('ROLLBACK_REQUIRED'), 'ROLLBACK_OR_REQUIRE_OPERATOR');
  assert.equal(classifyRecovery('RECOVERY_REQUIRED'), 'BLOCK_WRITES_REQUIRE_OPERATOR');
});

test('only a verified promotion may be committed', () => {
  assert.throws(() => transition('CANDIDATE_PROMOTED', 'COMMITTED'), /Illegal restore state transition/u);
  assert.throws(() => transition('LIVE_DISPLACED', 'COMMITTED'), /Illegal restore state transition/u);
  assert.equal(transition('POST_PROMOTION_VERIFIED', 'COMMITTED'), 'COMMITTED');
});
