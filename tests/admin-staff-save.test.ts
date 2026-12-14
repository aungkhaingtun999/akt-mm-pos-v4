import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const admin = readFileSync(new URL('../src/components/AdminControlView.tsx', import.meta.url), 'utf8');

test('staff role, permission, and account status edits are staged locally', () => {
  assert.match(admin, /const \[staffDrafts, setStaffDrafts\]/u);
  assert.match(admin, /stageStaffChange\(member, \{/u);
  assert.match(admin, /role: e\.target\.value as Exclude<OperatorRole, 'super_admin'>/u);
  assert.match(admin, /permissions: \{ \[perm\.key\]: !enabled \}/u);
  assert.match(admin, /active: !displayedActive/u);
  assert.doesNotMatch(admin, /onChange=\{\(e\) =>\s*onUpdateStaff\(member\.id,\s*\{\s*role:/u);
});

test('pending staff edits expose Save Changes and Cancel without a comment field', () => {
  assert.match(admin, /\{hasPendingChanges && \(/u);
  assert.match(admin, /Save Changes/u);
  assert.match(admin, /saveStaffChanges\(member\)/u);
  assert.match(admin, /Cancel/u);
  assert.doesNotMatch(admin, /comment|reason for change|change note/iu);
});

test('staff updates are sent once from Save and failed saves retain the draft', () => {
  assert.match(admin, /await onUpdateStaff\(member\.id, draft\)/u);
  assert.match(admin, /catch \(err\) \{\s*setStaffError/u);
  assert.match(admin, /delete copy\[member\.id\]/u);
});
